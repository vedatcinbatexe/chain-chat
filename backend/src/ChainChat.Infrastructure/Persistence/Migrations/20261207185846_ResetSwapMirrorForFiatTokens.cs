using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChainChat.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ResetSwapMirrorForFiatTokens : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // tUSD and tBTC were replaced by new USD, TRY and BTC token contracts. Orders and trades in the old tokens
            // can no longer be priced or shown in a pair, so the mirror starts empty; the old orders stay on the chain
            // (their makers can still cancel them with cast) and new orders are indexed as before.
            migrationBuilder.Sql("DELETE FROM swap_fills;");
            migrationBuilder.Sql("DELETE FROM swap_orders;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {

        }
    }
}
