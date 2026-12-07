using System.Text.Json.Serialization;

namespace ChainChat.Core.Market;

/// <summary>Where an asset's fiat value came from. Sent as its name.</summary>
[JsonConverter(typeof(JsonStringEnumConverter<PriceSource>))]
public enum PriceSource
{
    /// <summary>The last trade of a pair against USD or TRY (e.g. ETH/USD).</summary>
    Market,

    /// <summary>The last trade against another asset whose value is known (e.g. CHAT/ETH × ETH/USD).</summary>
    Cross,

    /// <summary>No trade to go by: a fixed reference price, an estimate only.</summary>
    Reference,
}

/// <param name="Usd">The value of one unit in US dollars.</param>
/// <param name="Try">The value of one unit in Turkish lira.</param>
/// <param name="Pair">The pair the price came from ("ETH/USD"); null for a reference price.</param>
public sealed record AssetValue(string Symbol, double Usd, double Try, PriceSource Source, string? Pair);

/// <param name="UsdTry">Lira per dollar: the last USD/TRY trade, or the reference rate.</param>
public sealed record FiatValues(double UsdTry, PriceSource UsdTrySource, IReadOnlyList<AssetValue> Assets);

/// <summary>A pair's last trade: <paramref name="Price"/> units of the quote for one unit of the base.</summary>
public sealed record LastTrade(string Base, string Quote, double Price);

/// <summary>
/// What each asset is worth in USD and TRY, taken from the order book's own trades (SDD §6.12). USD and TRY are
/// tokenized fiat, so a wallet's total is its balances priced at the markets they trade in: ETH at the last ETH/USD
/// trade, BTC at BTC/TRY converted with USD/TRY, CHAT through CHAT/ETH if that is its only market. Only an asset
/// that has never traded falls back to a fixed reference price.
/// </summary>
public static class FiatValuation
{
    public const string Usd = "USD";
    public const string Try = "TRY";

    /// <summary>Lira per dollar when USD/TRY has not traded yet.</summary>
    public const double ReferenceUsdTry = 42.5;

    /// <summary>Dollar prices used only for assets with no trade to go by.</summary>
    public static readonly IReadOnlyDictionary<string, double> ReferenceUsd = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase)
    {
        ["ETH"] = 3_600,
        ["BTC"] = 98_000,
        ["CHAT"] = 0.12,
    };

    public static FiatValues Value(IEnumerable<string> symbols, IEnumerable<LastTrade> trades)
    {
        var markets = trades.Where(t => t.Price > 0 && double.IsFinite(t.Price)).ToList();

        var usdTryTrade = markets.FirstOrDefault(t => Is(t.Base, Usd) && Is(t.Quote, Try));
        var usdTryInverse = markets.FirstOrDefault(t => Is(t.Base, Try) && Is(t.Quote, Usd));
        var (usdTry, usdTrySource) = usdTryTrade is not null ? (usdTryTrade.Price, PriceSource.Market)
            : usdTryInverse is not null ? (1 / usdTryInverse.Price, PriceSource.Market)
            : (ReferenceUsdTry, PriceSource.Reference);

        // Dollar value per asset, with where it came from. The two fiat currencies anchor everything else.
        var known = new Dictionary<string, (double Usd, PriceSource Source, string? Pair)>(StringComparer.OrdinalIgnoreCase)
        {
            [Usd] = (1, usdTrySource, usdTrySource == PriceSource.Market ? "USD/TRY" : null),
            [Try] = (1 / usdTry, usdTrySource, usdTrySource == PriceSource.Market ? "USD/TRY" : null),
        };

        // A trade against fiat first (USD, then TRY); then trades against anything already priced, until nothing changes.
        Learn(markets, known, other => Is(other, Usd), PriceSource.Market);
        Learn(markets, known, other => Is(other, Try), PriceSource.Market);
        while (Learn(markets, known, _ => true, PriceSource.Cross)) { }

        var assets = symbols.Select(symbol =>
        {
            if (known.TryGetValue(symbol, out var v)) return new AssetValue(symbol, v.Usd, v.Usd * usdTry, v.Source, v.Pair);
            var reference = ReferenceUsd.GetValueOrDefault(symbol);
            return new AssetValue(symbol, reference, reference * usdTry, PriceSource.Reference, null);
        }).ToList();
        return new FiatValues(usdTry, usdTrySource, assets);
    }

    /// <summary>Prices every unpriced asset that traded against a priced one accepted by <paramref name="against"/>.</summary>
    private static bool Learn(List<LastTrade> markets, Dictionary<string, (double Usd, PriceSource Source, string? Pair)> known, Func<string, bool> against, PriceSource source)
    {
        var learned = false;
        foreach (var t in markets)
        {
            var pair = $"{t.Base}/{t.Quote}";
            if (!known.ContainsKey(t.Base) && known.TryGetValue(t.Quote, out var quote) && against(t.Quote))
            {
                known[t.Base] = (t.Price * quote.Usd, source, pair);
                learned = true;
            }
            else if (!known.ContainsKey(t.Quote) && known.TryGetValue(t.Base, out var @base) && against(t.Base))
            {
                known[t.Quote] = (@base.Usd / t.Price, source, pair);
                learned = true;
            }
        }
        return learned;
    }

    private static bool Is(string symbol, string expected) => string.Equals(symbol, expected, StringComparison.OrdinalIgnoreCase);
}
