using System.Globalization;
using System.Numerics;
using ChainChat.Api.Auth;
using ChainChat.Core.Crypto;
using ChainChat.Core.Domain;
using ChainChat.Core.Market;
using ChainChat.Infrastructure.Chain;
using ChainChat.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace ChainChat.Api.Endpoints;

/// <summary>
/// Order books and trade history built from the SwapDesk contract's events (SDD §6.11). A pair such as BTC/USD
/// has a base asset (what is bought and sold) and a quote asset (what prices are in). Asks are orders that sell
/// the base; bids are orders that sell the quote to buy the base. This is a read-only view: apps fill an order
/// with a transaction of their own, after reading its terms from the contract.
/// </summary>
public static class MarketEndpoints
{
    /// <summary>A pair in the markets list, with its last 24 hours (prices in quote per base, volumes in whole units).</summary>
    /// <param name="Trades">Fills in the last 24 hours.</param>
    /// <param name="Change24h">Last price against the first trade of the last 24 hours, as a share (0.012 = +1.2 %).</param>
    /// <param name="Sparkline">The closing price of each half hour of the last 24 hours, oldest first (quiet ones repeat the last close).</param>
    public sealed record MarketPair(
        string Base, string Quote, int OpenOrders, int Trades, double? LastPrice, DateTimeOffset? LastTradeAt,
        double? Change24h, double? High24h, double? Low24h, double Volume24h, double QuoteVolume24h, IReadOnlyList<double> Sparkline);

    private static readonly TimeSpan SparkStep = TimeSpan.FromMinutes(30);

    /// <summary>One OHLC bar: prices in quote per base, volumes in whole units.</summary>
    public sealed record Candle(DateTimeOffset Time, double Open, double High, double Low, double Close, double Volume, double QuoteVolume, int Trades);

    /// <summary>Candle widths the chart offers, and the longest span each may cover (so a request stays small).</summary>
    private static readonly Dictionary<string, TimeSpan> CandleSteps = new()
    {
        ["1m"] = TimeSpan.FromMinutes(1),
        ["5m"] = TimeSpan.FromMinutes(5),
        ["15m"] = TimeSpan.FromMinutes(15),
        ["30m"] = TimeSpan.FromMinutes(30),
        ["1h"] = TimeSpan.FromHours(1),
        ["4h"] = TimeSpan.FromHours(4),
        ["1d"] = TimeSpan.FromDays(1),
    };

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

    /// <param name="SellAmount">Of the order's sell asset — what the taker receives from this order.</param>
    /// <param name="Pay">Of the order's buy asset — what the taker pays this maker.</param>
    public sealed record QuoteLeg(long OrderId, string Maker, string? MakerUsername, string SellAmount, string Pay, double Price);

    /// <param name="Side">"buy": the taker receives the base and pays the quote; "sell": the other way round.</param>
    /// <param name="BaseAmount">How much of the base the match covers; less than requested if the book is too thin.</param>
    /// <param name="Complete">True if the whole requested amount could be matched.</param>
    public sealed record MarketQuote(
        string Side, string Base, string Quote, string Requested, string BaseAmount, string QuoteAmount,
        double AveragePrice, bool Complete, IReadOnlyList<QuoteLeg> Legs);

    /// <summary>One of the caller's own fills, seen from their side.</summary>
    /// <param name="Side">"buy" when the caller received the base, "sell" when they gave it.</param>
    /// <param name="Role">"taker" when the caller filled someone's order, "maker" when their order was filled.</param>
    public sealed record MyTrade(
        long OrderId, string Base, string Quote, string Side, string Role, string Counterparty, string? CounterpartyUsername,
        string BaseAmount, string QuoteAmount, double Price, string TxHash, DateTimeOffset FilledAt);

    public static void MapMarketEndpoints(this WebApplication app)
    {
        var market = app.MapGroup("/api/v1/market").RequireAuthorization().WithTags("Market");
        market.MapGet("/pairs", ListPairs).WithSummary("Every pair that has had a swap order, with open orders and the last price");
        market.MapGet("/book", GetBook).WithSummary("Open orders of one pair: asks (selling the base) and bids (buying it)");
        market.MapGet("/candles", Candles).WithSummary("OHLC candles of one pair (interval 1m, 5m, 15m, 30m, 1h, 4h or 1d), oldest first; gaps filled with the previous close");
        market.MapGet("/trades", ListTrades).WithSummary("Recent fills of one pair, newest first");
        market.MapGet("/history", MyHistory).WithSummary("The caller's own fills, as maker or taker, newest first; optionally of one pair");
        market.MapGet("/prices", Prices).WithSummary("What each asset is worth in USD and TRY, from the last trades of its pairs");
        market.MapGet("/quote", Quote).WithSummary("Matches a buy or sell against the best open orders (within an optional price limit); the app settles the legs in one transaction");
    }

    private static int DecimalsOf(AssetCatalog catalog, string symbol) => catalog.Find(symbol)?.Decimals ?? 18;

    private static async Task<IResult> ListPairs(ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct) =>
        Results.Ok(await PairsAsync(db, catalog, time, ct));

    /// <summary>
    /// Every asset's value in USD and TRY (SDD §6.12): USD and TRY are tokens like any other, so a wallet's total is
    /// its balances priced at the last trades of the fiat pairs, with fixed reference prices only for assets that
    /// never traded.
    /// </summary>
    private static async Task<IResult> Prices(ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var pairs = await PairsAsync(db, catalog, time, ct);
        var values = FiatValuation.Value(
            catalog.Assets.Select(a => a.Symbol),
            pairs.Where(p => p.LastPrice is > 0).Select(p => new LastTrade(p.Base, p.Quote, p.LastPrice!.Value)));
        return Results.Ok(values);
    }

    /// <summary>
    /// Every pair the catalog's assets form, with its open orders, last price, 24 h figures and a sparkline.
    /// Aggregated in the database: the fills table is far too big to load.
    /// </summary>
    private static async Task<List<MarketPair>> PairsAsync(ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var since = now.AddDays(-1);
        var symbols = catalog.Assets.Select(a => a.Symbol).ToList();
        var pairs = symbols.SelectMany((a, i) => symbols.Skip(i + 1).Select(b => MarketPairs.Orient(a, b))).ToList();

        var open = await db.SwapOrders.AsNoTracking()
            .Where(o => o.Status == SwapOrderStatus.Open && o.ExpiresAt > now)
            .GroupBy(o => new { o.SellAsset, o.BuyAsset })
            .Select(g => new { g.Key.SellAsset, g.Key.BuyAsset, Count = g.Count() })
            .ToListAsync(ct);
        var activity = await MarketQueries.PairActivityAsync(db, pairs, since, ct);
        var closes = (await MarketQueries.ClosesAsync(db, pairs, SparkStep, since, ct)).ToLookup(c => (c.Base, c.Quote));

        // The half-hour buckets of the last 24 hours, aligned like the candles.
        var epoch = new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero);
        var lastBucket = epoch + TimeSpan.FromTicks((now - epoch).Ticks / SparkStep.Ticks * SparkStep.Ticks);
        var buckets = Enumerable.Range(0, 48).Select(i => lastBucket - SparkStep * (47 - i)).ToList();

        return activity
            .Select(a =>
            {
                var (bd, qd) = (DecimalsOf(catalog, a.Base), DecimalsOf(catalog, a.Quote));
                var scale = Math.Pow(10, bd - qd);
                double? lastPrice = a.LastSellAsset is null ? null : a.LastSellAsset == a.Base
                    ? MarketPairs.PriceOf(a.LastBuyAmount, a.LastSellAmount, qd, bd)
                    : MarketPairs.PriceOf(a.LastSellAmount, a.LastBuyAmount, qd, bd);
                var openOrders = open.Where(o => (o.SellAsset == a.Base && o.BuyAsset == a.Quote) || (o.SellAsset == a.Quote && o.BuyAsset == a.Base)).Sum(o => o.Count);
                double? change = a.Open is > 0 && lastPrice is { } last ? last / (a.Open.Value * scale) - 1 : null;

                // Sparkline: carry the last close through quiet buckets; before the first trade of the day, start
                // from the day's first price (or the last price, for a pair that did not trade today).
                var byTime = closes[(a.Base, a.Quote)].ToDictionary(c => c.Time, c => c.Close * scale);
                double? carried = a.Open is { } o ? o * scale : lastPrice;
                var spark = new List<double>();
                foreach (var bucket in buckets)
                {
                    if (byTime.TryGetValue(bucket, out var close)) carried = close;
                    if (carried is { } value) spark.Add(value);
                }

                return new MarketPair(
                    a.Base, a.Quote, openOrders, a.Trades, lastPrice, a.LastAt, change,
                    a.High * scale, a.Low * scale, a.BaseVolume / Math.Pow(10, bd), a.QuoteVolume / Math.Pow(10, qd), spark);
            })
            .Where(p => p.OpenOrders > 0 || p.LastTradeAt is not null)
            .OrderByDescending(p => p.Trades)
            .ThenByDescending(p => p.OpenOrders)
            .ToList();
    }

    /// <summary>
    /// OHLC candles for the chart (SDD §6.11): <paramref name="limit"/> bars of <paramref name="interval"/> up to now.
    /// A bucket without trades repeats the previous close with no volume, so the time axis has no holes once the pair
    /// has traded.
    /// </summary>
    private static async Task<IResult> Candles(string @base, string quote, string? interval, int? limit, ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var (b, q) = (Canonical(catalog, @base), Canonical(catalog, quote));
        if (b == q) return Results.BadRequest(new { error = "SameAsset" });
        if (!CandleSteps.TryGetValue(interval ?? "15m", out var step)) return Results.BadRequest(new { error = "InvalidInterval" });
        var count = Math.Clamp(limit ?? 100, 1, 500);

        var now = time.GetUtcNow();
        var epoch = new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero);
        var current = epoch + TimeSpan.FromTicks((now - epoch).Ticks / step.Ticks * step.Ticks);
        var from = current - step * (count - 1);
        var raw = await MarketQueries.CandlesAsync(db, b, q, step, from, ct);

        var (bd, qd) = (DecimalsOf(catalog, b), DecimalsOf(catalog, q));
        var priceScale = Math.Pow(10, bd - qd);
        var (baseScale, quoteScale) = (Math.Pow(10, bd), Math.Pow(10, qd));
        var byTime = raw.ToDictionary(c => c.Time);

        var candles = new List<Candle>();
        double? previous = null;
        for (var t = from; t <= current; t += step)
        {
            if (byTime.TryGetValue(t, out var c))
            {
                candles.Add(new Candle(t, c.Open * priceScale, c.High * priceScale, c.Low * priceScale, c.Close * priceScale, c.BaseVolume / baseScale, c.QuoteVolume / quoteScale, c.Trades));
                previous = c.Close * priceScale;
            }
            else if (previous is { } close)
            {
                candles.Add(new Candle(t, close, close, close, close, 0, 0, 0));
            }
        }
        return Results.Ok(candles);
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
                ask ? MarketPairs.PriceOf(o.BuyAmount, o.SellAmount, qd, bd) : MarketPairs.PriceOf(o.SellAmount, o.BuyAmount, qd, bd),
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
                MarketPairs.PriceOf(quoteAmount, baseAmount, qd, bd),
                f.TxHash,
                f.FilledAt);
        }).ToList());
    }

    /// <summary>
    /// The caller's trade history (SDD §6.11): every fill where they took an order or their order was taken, priced
    /// in the pair's quote asset. Pass <paramref name="base"/> and <paramref name="quote"/> for one pair only.
    /// </summary>
    private static async Task<IResult> MyHistory(string? @base, string? quote, int? limit, HttpContext context, ChainChatDbContext db, AssetCatalog catalog, CancellationToken ct)
    {
        var me = EthAddress.Normalize(context.User.WalletAddress());
        var take = Math.Clamp(limit ?? 100, 1, 500);
        var query = db.SwapFills.AsNoTracking().Where(f => f.Maker == me || f.Taker == me);
        if (!string.IsNullOrWhiteSpace(@base) && !string.IsNullOrWhiteSpace(quote))
        {
            var (b, q) = (Canonical(catalog, @base), Canonical(catalog, quote));
            query = query.Where(f => (f.SellAsset == b && f.BuyAsset == q) || (f.SellAsset == q && f.BuyAsset == b));
        }
        var fills = await query.OrderByDescending(f => f.Id).Take(take).ToListAsync(ct);
        var names = await UsernamesAsync(db, fills.SelectMany(f => new[] { f.Maker, f.Taker }), ct);

        return Results.Ok(fills.Select(f =>
        {
            var (b, q) = MarketPairs.Orient(f.SellAsset, f.BuyAsset);
            var taker = f.Taker == me;
            // The taker received the order's sell asset; the maker received its buy asset.
            var received = taker ? f.SellAsset : f.BuyAsset;
            var (baseAmount, quoteAmount) = f.SellAsset == b ? (f.SellAmount, f.BuyAmount) : (f.BuyAmount, f.SellAmount);
            var other = taker ? f.Maker : f.Taker;
            return new MyTrade(
                f.OrderId, b, q,
                received == b ? "buy" : "sell",
                taker ? "taker" : "maker",
                EthAddress.ToChecksum(other),
                names.GetValueOrDefault(other),
                Wei(baseAmount), Wei(quoteAmount),
                MarketPairs.PriceOf(quoteAmount, baseAmount, DecimalsOf(catalog, q), DecimalsOf(catalog, b)),
                f.TxHash, f.FilledAt);
        }).ToList());
    }

    /// <summary>
    /// The matching engine's answer for "buy (or sell) <paramref name="amount"/> of the base": which orders to take, how
    /// much of each, and what it costs. Buying takes asks, cheapest first; selling takes bids, highest first. The
    /// caller's own orders are left out (the contract would refuse them). Nothing is reserved: the app sends the legs
    /// to SwapDesk.fillOrders, which re-prices every leg and fails as a whole if the book changed in between.
    /// </summary>
    /// <param name="limit">
    /// Optional price limit, quote per base, for a limit order that is marketable: a buy only takes asks at or below
    /// it, a sell only takes bids at or above it. Whatever is left over is the app's to place as a resting order.
    /// </param>
    private static async Task<IResult> Quote(string @base, string quote, string side, string amount, string? limit, HttpContext context, ChainChatDbContext db, AssetCatalog catalog, TimeProvider time, CancellationToken ct)
    {
        var (b, q) = (Canonical(catalog, @base), Canonical(catalog, quote));
        if (b == q) return Results.BadRequest(new { error = "SameAsset" });
        if (side is not ("buy" or "sell")) return Results.BadRequest(new { error = "InvalidSide" });
        if (!BigInteger.TryParse(amount, NumberStyles.None, CultureInfo.InvariantCulture, out var requested) || requested <= 0)
            return Results.BadRequest(new { error = "InvalidAmount" });
        double? priceLimit = null;
        if (!string.IsNullOrWhiteSpace(limit))
        {
            if (!double.TryParse(limit, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) || !double.IsFinite(parsed) || parsed <= 0)
                return Results.BadRequest(new { error = "InvalidLimit" });
            priceLimit = parsed;
        }

        var me = EthAddress.Normalize(context.User.WalletAddress());
        var now = time.GetUtcNow();
        var buying = side == "buy";
        // Buying the base takes orders that sell it; selling the base takes orders that buy it.
        var (sells, buys) = buying ? (b, q) : (q, b);
        var orders = await db.SwapOrders.AsNoTracking()
            .Where(o => o.Status == SwapOrderStatus.Open && o.ExpiresAt > now && o.Maker != me && o.SellAsset == sells && o.BuyAsset == buys)
            .ToListAsync(ct);
        var (bd, qd) = (DecimalsOf(catalog, b), DecimalsOf(catalog, q));
        if (priceLimit is { } cap)
        {
            // An order's price in quote per base: asks sell the base, bids sell the quote. A hair of tolerance so a
            // limit typed from the book's rounded price still includes that order.
            double PriceOfOrder(SwapOrder o) => buying ? MarketPairs.PriceOf(o.BuyAmount, o.SellAmount, qd, bd) : MarketPairs.PriceOf(o.SellAmount, o.BuyAmount, qd, bd);
            var tolerance = cap * 1e-9;
            orders = orders.Where(o => buying ? PriceOfOrder(o) <= cap + tolerance : PriceOfOrder(o) >= cap - tolerance).ToList();
        }
        var book = orders.Select(o => new BookOrder(o.Id, o.SellAmount, o.BuyAmount, o.SellRemaining, o.BuyRemaining)).ToList();

        var match = buying ? OrderMatcher.ForReceive(book, requested) : OrderMatcher.ForSpend(book, requested);
        var byId = orders.ToDictionary(o => o.Id);
        var names = await UsernamesAsync(db, orders.Select(o => o.Maker), ct);

        // What was received and paid, in base and quote terms.
        var (baseAmount, quoteAmount) = buying ? (match.Received, match.Paid) : (match.Paid, match.Received);
        var legs = match.Legs.Select(l =>
        {
            var o = byId[l.OrderId];
            var price = buying ? MarketPairs.PriceOf(l.Pay, l.SellAmount, qd, bd) : MarketPairs.PriceOf(l.SellAmount, l.Pay, qd, bd);
            return new QuoteLeg(l.OrderId, EthAddress.ToChecksum(o.Maker), names.GetValueOrDefault(o.Maker), Wei(l.SellAmount), Wei(l.Pay), price);
        }).ToList();

        return Results.Ok(new MarketQuote(
            side, b, q, Wei(requested), Wei(baseAmount), Wei(quoteAmount),
            MarketPairs.PriceOf(quoteAmount, baseAmount, qd, bd), baseAmount == requested, legs));
    }

    /// <summary>The catalog's spelling of a symbol (so "try" finds TRY); anything else is used as given.</summary>
    private static string Canonical(AssetCatalog catalog, string symbol) => catalog.Find(symbol.Trim())?.Symbol ?? symbol.Trim();

    private static string Wei(BigInteger value) => value.ToString(CultureInfo.InvariantCulture);

    private static async Task<Dictionary<string, string>> UsernamesAsync(ChainChatDbContext db, IEnumerable<string> addresses, CancellationToken ct)
    {
        var wanted = addresses.Distinct().ToList();
        return await db.Users.AsNoTracking().Where(u => wanted.Contains(u.Address)).ToDictionaryAsync(u => u.Address, u => u.Username, ct);
    }
}
