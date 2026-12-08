using System.Numerics;
using ChainChat.Core.Crypto;
using ChainChat.Core.Domain;
using ChainChat.Core.Market;
using ChainChat.Infrastructure.Assets;
using ChainChat.Infrastructure.Chain;
using ChainChat.Infrastructure.Notifications;
using ChainChat.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Nethereum.ABI.FunctionEncoding.Attributes;
using Nethereum.RPC.Eth.DTOs;

namespace ChainChat.Infrastructure.Indexing;

/// <summary>SwapDesk.OrderCreated(uint256 indexed id, address indexed maker, address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry)</summary>
[Event("OrderCreated")]
public sealed class SwapOrderCreatedEvent : IEventDTO
{
    [Parameter("uint256", "id", 1, true)]
    public BigInteger Id { get; set; }

    [Parameter("address", "maker", 2, true)]
    public string Maker { get; set; } = "";

    [Parameter("address", "sellToken", 3, false)]
    public string SellToken { get; set; } = "";

    [Parameter("uint256", "sellAmount", 4, false)]
    public BigInteger SellAmount { get; set; }

    [Parameter("address", "buyToken", 5, false)]
    public string BuyToken { get; set; } = "";

    [Parameter("uint256", "buyAmount", 6, false)]
    public BigInteger BuyAmount { get; set; }

    [Parameter("uint64", "expiry", 7, false)]
    public ulong Expiry { get; set; }
}

/// <summary>SwapDesk.OrderFilled(uint256 indexed id, address indexed maker, address indexed taker, uint256 sellAmount, uint256 buyAmount, uint256 sellRemaining)</summary>
[Event("OrderFilled")]
public sealed class SwapOrderFilledEvent : IEventDTO
{
    [Parameter("uint256", "id", 1, true)]
    public BigInteger Id { get; set; }

    [Parameter("address", "maker", 2, true)]
    public string Maker { get; set; } = "";

    [Parameter("address", "taker", 3, true)]
    public string Taker { get; set; } = "";

    [Parameter("uint256", "sellAmount", 4, false)]
    public BigInteger SellAmount { get; set; }

    [Parameter("uint256", "buyAmount", 5, false)]
    public BigInteger BuyAmount { get; set; }

    [Parameter("uint256", "sellRemaining", 6, false)]
    public BigInteger SellRemaining { get; set; }
}

/// <summary>SwapDesk.OrderCancelled(uint256 indexed id, address indexed maker, uint256 refunded)</summary>
[Event("OrderCancelled")]
public sealed class SwapOrderCancelledEvent : IEventDTO
{
    [Parameter("uint256", "id", 1, true)]
    public BigInteger Id { get; set; }

    [Parameter("address", "maker", 2, true)]
    public string Maker { get; set; } = "";

    [Parameter("uint256", "refunded", 3, false)]
    public BigInteger Refunded { get; set; }
}

/// <summary>Tells apps that an order book changed (implemented by the API with SignalR).</summary>
public interface IMarketNotifier
{
    Task MarketChangedAsync(string sellAsset, string buyAsset, CancellationToken ct);
}

public sealed class NullMarketNotifier : IMarketNotifier
{
    public Task MarketChangedAsync(string sellAsset, string buyAsset, CancellationToken ct) => Task.CompletedTask;
}

/// <summary>
/// Mirrors the SwapDesk contract's orders and every fill (SDD §6.9, §6.11) — the order books and trade history
/// apps show — and tells a maker when someone bought from their offer. The contract settles swaps by itself; this
/// copy decides nothing, and apps read an order's state from the chain before filling it.
/// </summary>
public sealed class SwapIndexer(
    IServiceScopeFactory scopes,
    ChainClient chain,
    ContractDeployments deployments,
    AssetCatalog catalog,
    IUserNotifier users,
    IMarketNotifier market,
    IOptions<IndexerOptions> options,
    TimeProvider time,
    ILogger<SwapIndexer> logger) : ContractEventIndexer(scopes, chain, deployments, options, time, logger)
{
    private const string ZeroAddress = "0x0000000000000000000000000000000000000000";

    protected override string ContractName => ContractDeployments.SwapDesk;

    protected override async Task<IEnumerable<IndexedEvent>> FetchEventsAsync(string contract, BlockParameter from, BlockParameter to, CancellationToken ct)
    {
        var created = await GetEventsAsync<SwapOrderCreatedEvent>(contract, from, to, ct);
        var filled = await GetEventsAsync<SwapOrderFilledEvent>(contract, from, to, ct);
        var cancelled = await GetEventsAsync<SwapOrderCancelledEvent>(contract, from, to, ct);

        return created.Select(e => new IndexedEvent(e.Log, (db, token) => OnCreatedAsync(db, e.Event, e.Log, token)))
            .Concat(filled.Select(e => new IndexedEvent(e.Log, (db, token) => OnFilledAsync(db, e.Event, e.Log, token))))
            .Concat(cancelled.Select(e => new IndexedEvent(e.Log, (db, token) => OnCancelledAsync(db, e.Event, e.Log, token))));
    }

    /// <summary>ETH for the zero address, a known token's symbol, or the contract address of an unknown token.</summary>
    private string SymbolOf(string token) =>
        EthAddress.Normalize(token) == ZeroAddress ? "ETH" : catalog.FindByAddress(token)?.Symbol ?? EthAddress.Normalize(token);

    private async Task OnCreatedAsync(ChainChatDbContext db, SwapOrderCreatedEvent e, FilterLog log, CancellationToken ct)
    {
        var id = (long)e.Id;
        if (await db.SwapOrders.AnyAsync(o => o.Id == id, ct)) return;

        db.SwapOrders.Add(new SwapOrder
        {
            Id = id,
            Maker = EthAddress.Normalize(e.Maker),
            SellAsset = SymbolOf(e.SellToken),
            SellAmount = e.SellAmount,
            BuyAsset = SymbolOf(e.BuyToken),
            BuyAmount = e.BuyAmount,
            ExpiresAt = DateTimeOffset.FromUnixTimeSeconds((long)Math.Min(e.Expiry, (ulong)DateTimeOffset.MaxValue.ToUnixTimeSeconds())),
            Status = SwapOrderStatus.Open,
            SellRemaining = e.SellAmount,
            BuyRemaining = e.BuyAmount,
            CreateTxHash = log.TransactionHash.ToLowerInvariant(),
            CreatedAt = Time.GetUtcNow(),
        });
        await market.MarketChangedAsync(SymbolOf(e.SellToken), SymbolOf(e.BuyToken), ct);
    }

    private async Task OnFilledAsync(ChainChatDbContext db, SwapOrderFilledEvent e, FilterLog log, CancellationToken ct)
    {
        var id = (long)e.Id;
        var txHash = log.TransactionHash.ToLowerInvariant();
        var logIndex = (int)log.LogIndex.Value;
        if (db.SwapFills.Local.Any(f => f.TxHash == txHash && f.LogIndex == logIndex) ||
            await db.SwapFills.AnyAsync(f => f.TxHash == txHash && f.LogIndex == logIndex, ct)) return;

        // Created in the same batch and not saved yet, or in the database from an earlier one.
        var order = db.SwapOrders.Local.FirstOrDefault(o => o.Id == id) ?? await db.SwapOrders.FirstOrDefaultAsync(o => o.Id == id, ct);
        if (order is null || order.Status != SwapOrderStatus.Open) return;

        var taker = EthAddress.Normalize(e.Taker);
        order.Taker = taker;
        order.SellRemaining = e.SellRemaining;
        order.BuyRemaining = e.SellRemaining == 0 ? 0 : order.BuyRemaining - e.BuyAmount;
        if (e.SellRemaining == 0)
        {
            order.Status = SwapOrderStatus.Filled;
            order.CloseTxHash = txHash;
            order.ClosedAt = Time.GetUtcNow();
        }

        db.SwapFills.Add(new SwapFill
        {
            OrderId = id,
            Maker = order.Maker,
            Taker = taker,
            SellAsset = order.SellAsset,
            SellAmount = e.SellAmount,
            BuyAsset = order.BuyAsset,
            BuyAmount = e.BuyAmount,
            TxHash = txHash,
            LogIndex = logIndex,
            BlockNumber = (long)log.BlockNumber.Value,
            FilledAt = Time.GetUtcNow(),
        });

        var takerName = await db.Users.AsNoTracking().Where(u => u.Address == taker).Select(u => u.Username).FirstOrDefaultAsync(ct);
        var received = Format(e.BuyAmount, order.BuyAsset);
        var gave = Format(e.SellAmount, order.SellAsset);
        await users.NotifyAsync(order.Maker, FillNotification(order, e, takerName, gave, received), ct);
        await market.MarketChangedAsync(order.SellAsset, order.BuyAsset, ct);
        Logger.LogInformation("Swap order {Id} filled: {Taker} bought {Gave} for {Received}, {Remaining} left", id, taker, gave, received, e.SellRemaining);
    }

    private async Task OnCancelledAsync(ChainChatDbContext db, SwapOrderCancelledEvent e, FilterLog log, CancellationToken ct)
    {
        var id = (long)e.Id;
        var order = db.SwapOrders.Local.FirstOrDefault(o => o.Id == id) ?? await db.SwapOrders.FirstOrDefaultAsync(o => o.Id == id, ct);
        if (order is null || order.Status != SwapOrderStatus.Open) return;

        order.Status = SwapOrderStatus.Cancelled;
        order.SellRemaining = 0;
        order.BuyRemaining = 0;
        order.CloseTxHash = log.TransactionHash.ToLowerInvariant();
        order.ClosedAt = Time.GetUtcNow();
        await market.MarketChangedAsync(order.SellAsset, order.BuyAsset, ct);
    }

    /// <summary>
    /// Tells the maker their order traded, in market terms (SDD §6.11): "Sell order filled · ETH/USD — @bob bought
    /// 2 ETH @ 3,600.00 USD. You received 7,200 USD." A partial fill also says what is still on the book.
    /// </summary>
    private UserNotification FillNotification(SwapOrder order, SwapOrderFilledEvent e, string? takerName, string gave, string received)
    {
        var (b, q) = MarketPairs.Orient(order.SellAsset, order.BuyAsset);
        var makerSells = order.SellAsset == b; // an ask: the maker sells the base
        var (baseAmount, quoteAmount) = makerSells ? (e.SellAmount, e.BuyAmount) : (e.BuyAmount, e.SellAmount);
        var price = MarketPairs.PriceOf(quoteAmount, baseAmount, catalog.Find(q)?.Decimals ?? 18, catalog.Find(b)?.Decimals ?? 18);
        var who = takerName is null ? "Someone" : $"@{takerName}";
        var done = e.SellRemaining == 0;
        var title = $"{(makerSells ? "Sell" : "Buy")} order {(done ? "filled" : "partly filled")} · {b}/{q}";
        var trade = makerSells
            ? $"{who} bought {gave} @ {MarketPairs.FormatPrice(price)} {q}. You received {received}."
            : $"{who} sold you {received} @ {MarketPairs.FormatPrice(price)} {q} for {gave}.";
        var rest = done ? "" : $" {Format(e.SellRemaining, order.SellAsset)} is still on the book.";
        return new UserNotification("OrderFilled", title, trade + rest);
    }

    private string Format(BigInteger wei, string symbol) => catalog.Find(symbol) is { } asset ? AssetTransferService.Format(wei, asset) : $"{wei} of {symbol}";
}
