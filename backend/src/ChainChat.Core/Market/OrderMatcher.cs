using System.Numerics;

namespace ChainChat.Core.Market;

/// <summary>An open order as the matching engine sees it. Amounts are in the assets' smallest units.</summary>
/// <param name="SellAmount">What the maker offered (with <paramref name="BuyAmount"/> it sets the price).</param>
/// <param name="SellRemaining">What is still for sale.</param>
/// <param name="BuyRemaining">What the maker is still owed for <paramref name="SellRemaining"/>.</param>
public sealed record BookOrder(long Id, BigInteger SellAmount, BigInteger BuyAmount, BigInteger SellRemaining, BigInteger BuyRemaining);

/// <summary>One part of a match: take <paramref name="SellAmount"/> of order <paramref name="OrderId"/> and pay <paramref name="Pay"/>.</summary>
public sealed record MatchLeg(long OrderId, BigInteger SellAmount, BigInteger Pay);

public sealed record MatchResult(IReadOnlyList<MatchLeg> Legs, BigInteger Received, BigInteger Paid);

/// <summary>
/// The market's matching engine (SDD §6.11): turns "buy 1.5 ETH" or "sell 1.5 ETH" into fills of the best open
/// orders, best price first, possibly several. Every leg is priced exactly like SwapDesk's quote(), so the batch
/// fill the app sends with these legs costs what the engine says, and the contract checks every leg again.
/// </summary>
public static class OrderMatcher
{
    /// <summary>At most this many orders in one batch, to keep the transaction's gas bounded.</summary>
    public const int MaxLegs = 20;

    /// <summary>
    /// What SwapDesk charges for <paramref name="sellAmount"/> of an order: everything that is left costs exactly what is
    /// still owed; a part costs the maker's price rounded up and must leave something owed. Null if the contract
    /// would refuse the fill.
    /// </summary>
    public static BigInteger? Price(BookOrder order, BigInteger sellAmount)
    {
        if (sellAmount <= 0 || sellAmount > order.SellRemaining) return null;
        if (sellAmount == order.SellRemaining) return order.BuyRemaining;
        var pay = CeilDiv(sellAmount * order.BuyAmount, order.SellAmount);
        return pay < order.BuyRemaining ? pay : null;
    }

    /// <summary>Receive up to <paramref name="want"/> of the orders' sell asset, paying as little as possible.</summary>
    public static MatchResult ForReceive(IEnumerable<BookOrder> orders, BigInteger want)
    {
        var legs = new List<MatchLeg>();
        foreach (var order in BestFirst(orders))
        {
            if (want <= 0 || legs.Count == MaxLegs) break;
            var take = BigInteger.Min(want, order.SellRemaining);
            var leg = Leg(order, take, BigInteger.MinusOne);
            if (leg is null) continue;
            legs.Add(leg);
            want -= leg.SellAmount;
        }
        return Result(legs);
    }

    /// <summary>Spend up to <paramref name="budget"/> of the orders' buy asset, receiving as much as possible.</summary>
    public static MatchResult ForSpend(IEnumerable<BookOrder> orders, BigInteger budget)
    {
        var legs = new List<MatchLeg>();
        foreach (var order in BestFirst(orders))
        {
            if (budget <= 0 || legs.Count == MaxLegs) break;
            // As much as the budget buys at this order's price; the whole rest if the budget covers what is owed.
            var take = budget >= order.BuyRemaining ? order.SellRemaining : BigInteger.Min(order.SellRemaining, budget * order.SellAmount / order.BuyAmount);
            var leg = Leg(order, take, budget);
            if (leg is null) continue;
            legs.Add(leg);
            budget -= leg.Pay;
        }
        return Result(legs);
    }

    /// <summary>
    /// A fill of up to <paramref name="take"/> that the contract accepts and that costs at most <paramref name="budget"/>
    /// (negative: no limit). A part that would leave the rest owing nothing is shrunk to the largest part allowed.
    /// </summary>
    private static MatchLeg? Leg(BookOrder order, BigInteger take, BigInteger budget)
    {
        if (take <= 0) return null;
        var pay = Price(order, take);
        if (pay is null && take < order.SellRemaining && order.BuyRemaining > 1)
        {
            // ceil(cap * buy / sell) <= buyRemaining - 1, so this part always leaves something owed.
            take = BigInteger.Min(take, (order.BuyRemaining - 1) * order.SellAmount / order.BuyAmount);
            pay = Price(order, take);
        }
        if (pay is null || (budget >= 0 && pay > budget)) return null;
        return new MatchLeg(order.Id, take, pay.Value);
    }

    /// <summary>Cheapest first: the lowest payment per unit received (compared exactly, by cross-multiplying), then the oldest.</summary>
    private static IEnumerable<BookOrder> BestFirst(IEnumerable<BookOrder> orders) =>
        orders.Where(o => o.SellRemaining > 0 && o.SellAmount > 0)
            .OrderBy(o => o, Comparer<BookOrder>.Create((a, b) => (a.BuyAmount * b.SellAmount).CompareTo(b.BuyAmount * a.SellAmount)))
            .ThenBy(o => o.Id);

    private static MatchResult Result(List<MatchLeg> legs) =>
        new(legs, legs.Aggregate(BigInteger.Zero, (sum, l) => sum + l.SellAmount), legs.Aggregate(BigInteger.Zero, (sum, l) => sum + l.Pay));

    private static BigInteger CeilDiv(BigInteger a, BigInteger b) => (a + b - 1) / b;
}
