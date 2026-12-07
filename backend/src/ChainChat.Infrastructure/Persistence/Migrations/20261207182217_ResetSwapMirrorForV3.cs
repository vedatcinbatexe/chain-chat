using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChainChat.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ResetSwapMirrorForV3 : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // SwapDesk v3 (batch fills) is a new contract whose order ids start at 1 again. The rows below mirror the
            // previous contract and would clash with the new ids; the orders and trades themselves stay on the chain.
            migrationBuilder.Sql("DELETE FROM swap_fills;");
            migrationBuilder.Sql("DELETE FROM swap_orders;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {

        }
    }
}
