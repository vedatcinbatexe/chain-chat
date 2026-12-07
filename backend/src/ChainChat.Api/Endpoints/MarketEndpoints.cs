using System.Globalization;
using System.Numerics;
using ChainChat.Core.Crypto;
using ChainChat.Core.Domain;
using ChainChat.Infrastructure.Chain;
using ChainChat.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace ChainChat.Api.Endpoints;

/// <summary>
/// Order books and trade history built from the SwapDesk contract's events (SDD §6.11). A pair such as tBTC/tUSD
/// has a base asset (what is bought and sold) and a quote asset (what prices are in). Asks are orders that sell
/// the base; bids are orders that sell the quote to buy the base. This is a read-only view: apps fill an order
/// with a transaction of their own, after reading its terms from the contract.
/// </summary>
public static class MarketEndpoints
{
    /// <summary>Prices are quoted in the first of these that is in the pair: "1 tBTC = 60,000 tUSD", "1 ETH = 5 CHAT".</summary>
    private static readonly string[] QuotePriority = ["tUSD", "CHAT", "ETH", "tBTC"];

    public sealed record MarketPair(string Base, string Quote, int OpenOrders, int Trades, double? LastPrice, DateTimeOffset? LastTradeAt);

    /// <param name="Side">"ask" sells the base (a taker buys it), "bid" buys the base (a taker sells it).</param>
    /// <param name="BaseRemaining">Base asset still in the order, in its smallest unit (decimal string).</param>
    /// <param name="QuoteRemaining">Quote asset still in the order or still owed for it.</param>
    /// <param name="Price">Quote per one base, at the maker's price.</param>
    public sealed record BookEntry(
        long OrderId, string Side, string Maker, string? MakerUsername, string BaseRemaining, string QuoteRemaining,
        string BaseAmount, double Price, DateTimeOffset ExpiresAt, DateTimeOffset CreatedAt);

    public sealed record OrderBook(string Base, string Quote, IReadOnlyList<BookEntry> Asks, IReadOnlyList<BookEntry> Bids);

    /// <param name="Side">"buy" when the taker bought the base, "sell" when the taker sold it.</param>
    public sealed record Trade(
        long OrderId, string Side, string Maker, string? MakerUsername, string Taker, string? TakerUsername,
        string BaseAmount, string QuoteAmount, double Price, string TxHash, DateTimeOffset FilledAt);

    public static void MapMarketEndpoints(this WebApplication app)
    {
        var market = app.MapGroup("/api/v1/market").RequireAuthorization().WithTags("Market");
        market.MapGet("/pairs", ListPairs).WithSummary("Every pair that has had a swap order, with open orders and the last price");
        market.MapGet("/book", GetBook).WithSummary("Open orders of one pair: asks (selling the base) and bids (buying it)");
        market.MapGet("/trades", ListTrades).WithSummary("Recent fills of one pair, newest first");
    }

    /// <summary>The base and quote of the pair made of two assets.</summary>
    internal static (string Base, string Quote) Orient(string a, string b)
    {
        int Rank(string symbol) => Array.FindIndex(QuotePriority, s => string.Equals(s, symbol, StringComparison.OrdinalIgnoreCase)) is var i and >= 0 ? i : int.MaxValue;
        var (ra, rb) = (Rank(a), Rank(b));
        var aIsQuote = ra != rb ? ra < rb : string.CompareOrdinal(a, b) < 0;
        return aIsQuote ? (b, a) : (a, b);
    }

    /// <summary>Quote per one base, both converted from their smallest units.</summary>
    internal static double PriceOf(BigInteger quoteAmount, BigInteger baseAmount, int quoteDecimals, int baseDecimals) =>
        baseAmount.IsZero ? 0 : (double)quoteAmount / (double)baseAmount * Math.Pow(10, baseDecimals - quoteDecimals);

    private static int DecimalsOf(AssetCatalog catalog, string symbol) => catalog.Find(symbol)?.Decimals ?? 18;

    private static async Task<IResult> ListPairs(ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var orders = await db.SwapOrders.AsNoTracking().Select(o => new { o.SellAsset, o.BuyAsset, o.Status, o.ExpiresAt }).ToListAsync(ct);
        var fills = await db.SwapFills.AsNoTracking().OrderByDescending(f => f.Id).Select(f => new { f.SellAsset, f.BuyAsset, f.SellAmount, f.BuyAmount, f.FilledAt }).ToListAsync(ct);

        var pairs = orders
            .GroupBy(o => Orient(o.SellAsset, o.BuyAsset))
            .Select(g =>
            {
                var (baseAsset, quote) = g.Key;
                var pairFills = fills.Where(f => Orient(f.SellAsset, f.BuyAsset) == g.Key).ToList();
                var last = pairFills.FirstOrDefault();
                var (bd, qd) = (DecimalsOf(catalog, baseAsset), DecimalsOf(catalog, quote));
                double? lastPrice = last is null ? null : last.SellAsset == baseAsset
                    ? PriceOf(last.BuyAmount, last.SellAmount, qd, bd)
                    : PriceOf(last.SellAmount, last.BuyAmount, qd, bd);
                return new MarketPair(baseAsset, quote, g.Count(o => o.Status == SwapOrderStatus.Open && o.ExpiresAt > now), pairFills.Count, lastPrice, last?.FilledAt);
            })
            .OrderByDescending(p => p.OpenOrders)
            .ThenByDescending(p => p.LastTradeAt)
            .ToList();
        return Results.Ok(pairs);
    }

    private static async Task<IResult> GetBook(string @base, string quote, ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var (b, q) = (Canonical(catalog, @base), Canonical(catalog, quote));
        if (b == q) return Results.BadRequest(new { error = "SameAsset" });
        var now = time.GetUtcNow();
        var orders = await db.SwapOrders.AsNoTracking()
            .Where(o => o.Status == SwapOrderStatus.Open && o.ExpiresAt > now &&
                        ((o.SellAsset == b && o.BuyAsset == q) || (o.SellAsset == q && o.BuyAsset == b)))
            .ToListAsync(ct);
        var names = await UsernamesAsync(db, orders.Select(o => o.Maker), ct);
        var (bd, qd) = (DecimalsOf(catalog, b), DecimalsOf(catalog, q));

        BookEntry Entry(SwapOrder o)
        {
            var ask = o.SellAsset == b;
            return new BookEntry(
                o.Id,
                ask ? "ask" : "bid",
                EthAddress.ToChecksum(o.Maker),
                names.GetValueOrDefault(o.Maker),
                Wei(ask ? o.SellRemaining : o.BuyRemaining),
                Wei(ask ? o.BuyRemaining : o.SellRemaining),
                Wei(ask ? o.SellAmount : o.BuyAmount),
                ask ? PriceOf(o.BuyAmount, o.SellAmount, qd, bd) : PriceOf(o.SellAmount, o.BuyAmount, qd, bd),
                o.ExpiresAt,
                o.CreatedAt);
        }

        var entries = orders.Select(Entry).ToList();
        return Results.Ok(new OrderBook(
            b,
            q,
            entries.Where(e => e.Side == "ask").OrderBy(e => e.Price).ThenBy(e => e.CreatedAt).ToList(),
            entries.Where(e => e.Side == "bid").OrderByDescending(e => e.Price).ThenBy(e => e.CreatedAt).ToList()));
    }

    private static async Task<IResult> ListTrades(string @base, string quote, int? limit, ChainChatDbContext db, AssetCatalog catalog, CancellationToken ct)
    {
        var (b, q) = (Canonical(catalog, @base), Canonical(catalog, quote));
        var take = Math.Clamp(limit ?? 50, 1, 200);
        var fills = await db.SwapFills.AsNoTracking()
            .Where(f => (f.SellAsset == b && f.BuyAsset == q) || (f.SellAsset == q && f.BuyAsset == b))
            .OrderByDescending(f => f.Id)
            .Take(take)
            .ToListAsync(ct);
        var names = await UsernamesAsync(db, fills.SelectMany(f => new[] { f.Maker, f.Taker }), ct);
        var (bd, qd) = (DecimalsOf(catalog, b), DecimalsOf(catalog, q));

        return Results.Ok(fills.Select(f =>
        {
            var takerBought = f.SellAsset == b; // the taker received the maker's base asset
            var (baseAmount, quoteAmount) = takerBought ? (f.SellAmount, f.BuyAmount) : (f.BuyAmount, f.SellAmount);
            return new Trade(
                f.OrderId,
                takerBought ? "buy" : "sell",
                EthAddress.ToChecksum(f.Maker),
                names.GetValueOrDefault(f.Maker),
                EthAddress.ToChecksum(f.Taker),
                names.GetValueOrDefault(f.Taker),
                Wei(baseAmount),
                Wei(quoteAmount),
                PriceOf(quoteAmount, baseAmount, qd, bd),
                f.TxHash,
                f.FilledAt);
        }).ToList());
    }

    /// <summary>The catalog's spelling of a symbol (so "tbtc" finds tBTC); anything else is used as given.</summary>
    private static string Canonical(AssetCatalog catalog, string symbol) => catalog.Find(symbol.Trim())?.Symbol ?? symbol.Trim();

    private static string Wei(BigInteger value) => value.ToString(CultureInfo.InvariantCulture);

    private static async Task<Dictionary<string, string>> UsernamesAsync(ChainChatDbContext db, IEnumerable<string> addresses, CancellationToken ct)
    {
        var wanted = addresses.Distinct().ToList();
        return await db.Users.AsNoTracking().Where(u => wanted.Contains(u.Address)).ToDictionaryAsync(u => u.Address, u => u.Username, ct);
    }
}
