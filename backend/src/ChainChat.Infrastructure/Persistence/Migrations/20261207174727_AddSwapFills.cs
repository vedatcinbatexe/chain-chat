using System.Globalization;
using System;
using System.Numerics;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace ChainChat.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSwapFills : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // SwapDesk v2 (partial fills) is a new contract whose order ids start at 1 again. The rows below mirror the
            // previous contract and would clash with the new ids; the orders themselves stay on the chain.
            migrationBuilder.Sql("DELETE FROM swap_orders;");

            migrationBuilder.AddColumn<BigInteger>(
                name: "buy_remaining",
                table: "swap_orders",
                type: "numeric(78,0)",
                nullable: false,
                defaultValue: BigInteger.Parse("0", NumberFormatInfo.InvariantInfo));

            migrationBuilder.AddColumn<BigInteger>(
                name: "sell_remaining",
                table: "swap_orders",
                type: "numeric(78,0)",
                nullable: false,
                defaultValue: BigInteger.Parse("0", NumberFormatInfo.InvariantInfo));

            migrationBuilder.CreateTable(
                name: "swap_fills",
                columns: table => new
                {
                    id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    order_id = table.Column<long>(type: "bigint", nullable: false),
                    maker = table.Column<string>(type: "character varying(42)", maxLength: 42, nullable: false),
                    taker = table.Column<string>(type: "character varying(42)", maxLength: 42, nullable: false),
                    sell_asset = table.Column<string>(type: "character varying(42)", maxLength: 42, nullable: false),
                    sell_amount = table.Column<BigInteger>(type: "numeric(78,0)", nullable: false),
                    buy_asset = table.Column<string>(type: "character varying(42)", maxLength: 42, nullable: false),
                    buy_amount = table.Column<BigInteger>(type: "numeric(78,0)", nullable: false),
                    tx_hash = table.Column<string>(type: "character varying(66)", maxLength: 66, nullable: false),
                    log_index = table.Column<int>(type: "integer", nullable: false),
                    block_number = table.Column<long>(type: "bigint", nullable: false),
                    filled_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_swap_fills", x => x.id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_swap_fills_filled_at",
                table: "swap_fills",
                column: "filled_at");

            migrationBuilder.CreateIndex(
                name: "ix_swap_fills_order_id",
                table: "swap_fills",
                column: "order_id");

            migrationBuilder.CreateIndex(
                name: "ix_swap_fills_tx_hash_log_index",
                table: "swap_fills",
                columns: new[] { "tx_hash", "log_index" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "swap_fills");

            migrationBuilder.DropColumn(
                name: "buy_remaining",
                table: "swap_orders");

            migrationBuilder.DropColumn(
                name: "sell_remaining",
                table: "swap_orders");
        }
    }
}
