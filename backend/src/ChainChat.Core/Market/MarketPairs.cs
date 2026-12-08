using System.Globalization;
using System.Numerics;

namespace ChainChat.Core.Market;

/// <summary>How two assets form a market pair and how its prices are written (SDD §6.11, §6.12).</summary>
public static class MarketPairs
{
    /// <summary>
    /// Prices are quoted in the first of these that is in the pair, fiat first: "1 BTC = 4,200,000 TRY",
    /// "1 USD = 42 TRY", "1 ETH = 3,600 USD", "1 ETH = 36,000 CHAT".
    /// </summary>
    public static readonly string[] QuotePriority = ["TRY", "USD", "CHAT", "ETH", "BTC"];

    /// <summary>The base and quote of the pair made of two assets.</summary>
    public static (string Base, string Quote) Orient(string a, string b)
    {
        int Rank(string symbol) => Array.FindIndex(QuotePriority, s => string.Equals(s, symbol, StringComparison.OrdinalIgnoreCase)) is var i and >= 0 ? i : int.MaxValue;
        var (ra, rb) = (Rank(a), Rank(b));
        var aIsQuote = ra != rb ? ra < rb : string.CompareOrdinal(a, b) < 0;
        return aIsQuote ? (b, a) : (a, b);
    }

    /// <summary>Quote per one base, both converted from their smallest units.</summary>
    public static double PriceOf(BigInteger quoteAmount, BigInteger baseAmount, int quoteDecimals, int baseDecimals) =>
        baseAmount.IsZero ? 0 : (double)quoteAmount / (double)baseAmount * Math.Pow(10, baseDecimals - quoteDecimals);

    /// <summary>A price for people: two decimals from 1 up ("3,601.16"), six significant digits below ("0.120417").</summary>
    public static string FormatPrice(double price) =>
        price >= 1 ? price.ToString("#,0.00", CultureInfo.InvariantCulture) : price.ToString("0.######", CultureInfo.InvariantCulture);
}
