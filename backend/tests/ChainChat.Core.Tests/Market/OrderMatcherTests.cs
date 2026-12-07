using System.Numerics;
using ChainChat.Core.Market;

namespace ChainChat.Core.Tests.Market;

public class OrderMatcherTests
{
    private static readonly BigInteger E = BigInteger.Pow(10, 18);

    /// <summary>An untouched order selling <paramref name="sell"/> units for <paramref name="buy"/> units.</summary>
    private static BookOrder Order(long id, BigInteger sell, BigInteger buy) => new(id, sell, buy, sell, buy);

    [Fact]
    public void Buy_takes_the_cheapest_orders_first_and_splits_the_last_one()
    {
        // Asks for ETH, priced in tUSD: 42 per ETH, 40 per ETH, 45 per ETH.
        var orders = new[] { Order(1, 1 * E, 42 * E), Order(2, 1 * E, 40 * E), Order(3, 2 * E, 90 * E) };

        var match = OrderMatcher.ForReceive(orders, 15 * E / 10); // buy 1.5 ETH

        Assert.Equal([2L, 1L], match.Legs.Select(l => l.OrderId));
        Assert.Equal(E, match.Legs[0].SellAmount);
        Assert.Equal(E / 2, match.Legs[1].SellAmount);
        Assert.Equal(15 * E / 10, match.Received);
        Assert.Equal(61 * E, match.Paid); // 40 + 21
    }

    [Fact]
    public void Sell_spends_the_budget_on_the_best_bids()
    {
        // Bids: makers sell tUSD for ETH. Order 1 pays 50 tUSD per ETH, order 2 pays 40.
        var orders = new[] { Order(1, 100 * E, 2 * E), Order(2, 40 * E, 1 * E) };

        var match = OrderMatcher.ForSpend(orders, 25 * E / 10); // sell 2.5 ETH

        Assert.Equal([1L, 2L], match.Legs.Select(l => l.OrderId));
        Assert.Equal(2 * E, match.Legs[0].Pay); // all of order 1
        Assert.Equal(E / 2, match.Legs[1].Pay);
        Assert.Equal(120 * E, match.Received); // 100 + 20 tUSD
        Assert.Equal(25 * E / 10, match.Paid);
    }

    [Fact]
    public void Prices_every_leg_exactly_like_the_contract()
    {
        var order = Order(1, 3, 2); // 3 units for 2: one unit costs 2/3, rounded up to 1
        Assert.Equal(BigInteger.One, OrderMatcher.Price(order, 1));
        var afterOne = order with { SellRemaining = 2, BuyRemaining = 1 };
        Assert.Null(OrderMatcher.Price(afterOne, 1)); // would leave the last unit owing nothing
        Assert.Equal(BigInteger.One, OrderMatcher.Price(afterOne, 2)); // everything left costs what is owed
        Assert.Null(OrderMatcher.Price(order, 4));
    }

    [Fact]
    public void Shrinks_a_part_that_would_leave_nothing_owed()
    {
        var order = Order(1, 3, 2) with { SellRemaining = 2, BuyRemaining = 1 };
        // Wanting 1 of the 2 left is refused by the contract, and no smaller part exists: skip the order.
        Assert.Empty(OrderMatcher.ForReceive([order], 1).Legs);
        // Wanting both is fine.
        Assert.Single(OrderMatcher.ForReceive([order], 2).Legs);
    }

    [Fact]
    public void Reports_a_partial_match_when_the_book_is_too_thin()
    {
        var match = OrderMatcher.ForReceive([Order(1, E, 40 * E)], 3 * E);
        Assert.Equal(E, match.Received);
        Assert.Empty(OrderMatcher.ForReceive([], E).Legs);
    }
}
