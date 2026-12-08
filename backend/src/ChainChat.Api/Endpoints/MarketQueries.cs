using System.Data.Common;
using System.Globalization;
using System.Numerics;
using ChainChat.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;

namespace ChainChat.Api.Endpoints;

/// <summary>
/// Market statistics computed in the database (SDD §6.11). With traders active, <c>swap_fills</c> grows by tens of
/// thousands of rows a day, so candles and per-pair figures are aggregated in SQL over the
/// (sell_asset, buy_asset, filled_at) index instead of loading fills into memory.
/// </summary>
internal static class MarketQueries
{
    /// <summary>
    /// A pair's last fill and its last 24 hours. Prices are raw quote/base ratios of smallest units and volumes are
    /// smallest units: the caller scales them by the assets' decimals.
    /// </summary>
    public sealed record PairActivity(
        string Base, string Quote, string? LastSellAsset, BigInteger LastSellAmount, BigInteger LastBuyAmount, DateTimeOffset? LastAt,
        int Trades, double? Open, double? High, double? Low, double BaseVolume, double QuoteVolume);

    /// <summary>One OHLC bar; prices are raw quote/base ratios of smallest units, volumes are smallest units.</summary>
    public sealed record RawCandle(DateTimeOffset Time, double Open, double High, double Low, double Close, double BaseVolume, double QuoteVolume, int Trades);

    /// <summary>Last fill and 24 h figures of every pair, in one round trip. <paramref name="pairs"/> are (base, quote).</summary>
    public static async Task<List<PairActivity>> PairActivityAsync(ChainChatDbContext db, IReadOnlyList<(string Base, string Quote)> pairs, DateTimeOffset since, CancellationToken ct)
    {
        // The last fill: each direction separately, so both use the (sell_asset, buy_asset, filled_at) index.
        const string sql = """
            SELECT p.base, p.quote, l.sell_asset, l.sell_amount::text, l.buy_amount::text, l.filled_at,
                   s.trades, s.open, s.high, s.low, s.base_volume, s.quote_volume
            FROM unnest(@bases, @quotes) AS p(base, quote)
            LEFT JOIN LATERAL (
                SELECT * FROM (
                    (SELECT sell_asset, buy_asset, sell_amount, buy_amount, filled_at, id FROM swap_fills
                     WHERE sell_asset = p.base AND buy_asset = p.quote ORDER BY filled_at DESC, id DESC LIMIT 1)
                    UNION ALL
                    (SELECT sell_asset, buy_asset, sell_amount, buy_amount, filled_at, id FROM swap_fills
                     WHERE sell_asset = p.quote AND buy_asset = p.base ORDER BY filled_at DESC, id DESC LIMIT 1)
                ) last ORDER BY filled_at DESC, id DESC LIMIT 1
            ) l ON true
            LEFT JOIN LATERAL (
                SELECT count(*) AS trades,
                       ((array_agg(price ORDER BY id))[1])::float8 AS open,
                       max(price)::float8 AS high,
                       min(price)::float8 AS low,
                       coalesce(sum(base_amount), 0)::float8 AS base_volume,
                       coalesce(sum(quote_amount), 0)::float8 AS quote_volume
                FROM (
                    SELECT id,
                           CASE WHEN sell_asset = p.base THEN buy_amount / sell_amount ELSE sell_amount / buy_amount END AS price,
                           CASE WHEN sell_asset = p.base THEN sell_amount ELSE buy_amount END AS base_amount,
                           CASE WHEN sell_asset = p.base THEN buy_amount ELSE sell_amount END AS quote_amount
                    FROM swap_fills
                    WHERE ((sell_asset = p.base AND buy_asset = p.quote) OR (sell_asset = p.quote AND buy_asset = p.base))
                      AND filled_at > @since AND sell_amount > 0 AND buy_amount > 0
                ) day
            ) s ON true
            """;
        await using var command = await CommandAsync(db, sql, ct);
        command.Parameters.Add(new NpgsqlParameter("bases", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = pairs.Select(p => p.Base).ToArray() });
        command.Parameters.Add(new NpgsqlParameter("quotes", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = pairs.Select(p => p.Quote).ToArray() });
        command.Parameters.Add(new NpgsqlParameter("since", since.UtcDateTime));

        var rows = new List<PairActivity>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            var hasLast = !reader.IsDBNull(2);
            double? Nullable(int i) => reader.IsDBNull(i) ? null : reader.GetDouble(i);
            rows.Add(new PairActivity(
                reader.GetString(0),
                reader.GetString(1),
                hasLast ? reader.GetString(2) : null,
                hasLast ? BigInteger.Parse(reader.GetString(3), CultureInfo.InvariantCulture) : BigInteger.Zero,
                hasLast ? BigInteger.Parse(reader.GetString(4), CultureInfo.InvariantCulture) : BigInteger.Zero,
                hasLast ? new DateTimeOffset(reader.GetDateTime(5), TimeSpan.Zero) : null,
                (int)reader.GetInt64(6),
                Nullable(7), Nullable(8), Nullable(9),
                reader.GetDouble(10), reader.GetDouble(11)));
        }
        return rows;
    }

    /// <summary>The closing price of every pair per <paramref name="step"/> since <paramref name="since"/> (raw ratios), for sparklines.</summary>
    public static async Task<List<(string Base, string Quote, DateTimeOffset Time, double Close)>> ClosesAsync(
        ChainChatDbContext db, IReadOnlyList<(string Base, string Quote)> pairs, TimeSpan step, DateTimeOffset since, CancellationToken ct)
    {
        const string sql = """
            SELECT p.base, p.quote, date_bin(@step, f.filled_at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS bucket,
                   ((array_agg(CASE WHEN f.sell_asset = p.base THEN f.buy_amount / f.sell_amount ELSE f.sell_amount / f.buy_amount END ORDER BY f.id DESC))[1])::float8
            FROM unnest(@bases, @quotes) AS p(base, quote)
            JOIN swap_fills f
              ON ((f.sell_asset = p.base AND f.buy_asset = p.quote) OR (f.sell_asset = p.quote AND f.buy_asset = p.base))
             AND f.filled_at > @since AND f.sell_amount > 0 AND f.buy_amount > 0
            GROUP BY p.base, p.quote, bucket
            ORDER BY bucket
            """;
        await using var command = await CommandAsync(db, sql, ct);
        command.Parameters.Add(new NpgsqlParameter("bases", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = pairs.Select(p => p.Base).ToArray() });
        command.Parameters.Add(new NpgsqlParameter("quotes", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = pairs.Select(p => p.Quote).ToArray() });
        command.Parameters.Add(new NpgsqlParameter("step", step));
        command.Parameters.Add(new NpgsqlParameter("since", since.UtcDateTime));

        var rows = new List<(string, string, DateTimeOffset, double)>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            rows.Add((reader.GetString(0), reader.GetString(1), new DateTimeOffset(reader.GetDateTime(2), TimeSpan.Zero), reader.GetDouble(3)));
        }
        return rows;
    }

    /// <summary>OHLC bars of one pair since <paramref name="from"/>, <paramref name="step"/> wide, oldest first. Empty buckets are left out.</summary>
    public static async Task<List<RawCandle>> CandlesAsync(ChainChatDbContext db, string @base, string quote, TimeSpan step, DateTimeOffset from, CancellationToken ct)
    {
        const string sql = """
            WITH f AS (
                SELECT id, filled_at,
                       CASE WHEN sell_asset = @b THEN sell_amount ELSE buy_amount END AS base_amount,
                       CASE WHEN sell_asset = @b THEN buy_amount ELSE sell_amount END AS quote_amount
                FROM swap_fills
                WHERE ((sell_asset = @b AND buy_asset = @q) OR (sell_asset = @q AND buy_asset = @b)) AND filled_at >= @from
            )
            SELECT date_bin(@step, filled_at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS bucket,
                   ((array_agg(quote_amount / base_amount ORDER BY id))[1])::float8,
                   max(quote_amount / base_amount)::float8,
                   min(quote_amount / base_amount)::float8,
                   ((array_agg(quote_amount / base_amount ORDER BY id DESC))[1])::float8,
                   sum(base_amount)::float8,
                   sum(quote_amount)::float8,
                   count(*)
            FROM f
            WHERE base_amount > 0
            GROUP BY bucket
            ORDER BY bucket
            """;
        await using var command = await CommandAsync(db, sql, ct);
        command.Parameters.Add(new NpgsqlParameter("b", @base));
        command.Parameters.Add(new NpgsqlParameter("q", quote));
        command.Parameters.Add(new NpgsqlParameter("from", from.UtcDateTime));
        command.Parameters.Add(new NpgsqlParameter("step", step));

        var candles = new List<RawCandle>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            candles.Add(new RawCandle(
                new DateTimeOffset(reader.GetDateTime(0), TimeSpan.Zero),
                reader.GetDouble(1), reader.GetDouble(2), reader.GetDouble(3), reader.GetDouble(4),
                reader.GetDouble(5), reader.GetDouble(6), (int)reader.GetInt64(7)));
        }
        return candles;
    }

    private static async Task<DbCommand> CommandAsync(ChainChatDbContext db, string sql, CancellationToken ct)
    {
        var connection = db.Database.GetDbConnection();
        if (connection.State != System.Data.ConnectionState.Open) await connection.OpenAsync(ct);
        var command = connection.CreateCommand();
        command.CommandText = sql;
        return command;
    }
}
