using ChainChat.Core.Market;

namespace ChainChat.Core.Tests.Market;

public class FiatValuationTests
{
    private static readonly string[] Assets = ["ETH", "BTC", "CHAT", "USD", "TRY"];

    private static AssetValue Of(FiatValues values, string symbol) => values.Assets.Single(a => a.Symbol == symbol);

    [Fact]
    public void Prices_assets_at_their_fiat_markets_and_converts_with_usd_try()
    {
        var values = FiatValuation.Value(Assets, [
            new LastTrade("USD", "TRY", 40),
            new LastTrade("ETH", "USD", 3_000),
            new LastTrade("BTC", "TRY", 4_000_000), // only a lira market: 4,000,000 / 40 = 100,000 USD
        ]);

        Assert.Equal(40, values.UsdTry);
        Assert.Equal(PriceSource.Market, values.UsdTrySource);
        Assert.Equal(new AssetValue("ETH", 3_000, 120_000, PriceSource.Market, "ETH/USD"), Of(values, "ETH"));
        Assert.Equal(100_000, Of(values, "BTC").Usd, 6);
        Assert.Equal(4_000_000, Of(values, "BTC").Try, 6);
        Assert.Equal(new AssetValue("USD", 1, 40, PriceSource.Market, "USD/TRY"), Of(values, "USD"));
        Assert.Equal(0.025, Of(values, "TRY").Usd, 9);
    }

    [Fact]
    public void Prefers_the_dollar_market_and_goes_through_other_assets_when_needed()
    {
        var values = FiatValuation.Value(Assets, [
            new LastTrade("ETH", "USD", 3_000),
            new LastTrade("ETH", "TRY", 999_999), // ignored: ETH already has a dollar price
            new LastTrade("ETH", "CHAT", 30_000), // 1 CHAT = 3,000 / 30,000 = 0.1 USD
        ]);

        Assert.Equal(3_000, Of(values, "ETH").Usd);
        Assert.Equal(new AssetValue("CHAT", 0.1, 0.1 * FiatValuation.ReferenceUsdTry, PriceSource.Cross, "ETH/CHAT"), Of(values, "CHAT"));
        Assert.Equal(PriceSource.Reference, values.UsdTrySource);
    }

    [Fact]
    public void Falls_back_to_reference_prices_without_trades()
    {
        var values = FiatValuation.Value(Assets, []);

        var btc = Of(values, "BTC");
        Assert.Equal(PriceSource.Reference, btc.Source);
        Assert.Equal(FiatValuation.ReferenceUsd["BTC"], btc.Usd);
        Assert.Equal(FiatValuation.ReferenceUsd["BTC"] * FiatValuation.ReferenceUsdTry, btc.Try);
        Assert.Equal(1, Of(values, "USD").Usd);
    }
}
