using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChainChat.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSwapFillPairIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_swap_fills_sell_asset_buy_asset_filled_at",
                table: "swap_fills",
                columns: new[] { "sell_asset", "buy_asset", "filled_at" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_swap_fills_sell_asset_buy_asset_filled_at",
                table: "swap_fills");
        }
    }
}
