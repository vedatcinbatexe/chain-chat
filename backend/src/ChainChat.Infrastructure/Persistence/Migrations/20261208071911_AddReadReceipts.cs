using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ChainChat.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddReadReceipts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "delivered_up_to",
                table: "participants",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "read_up_to",
                table: "participants",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            // Existing chats start fully read and delivered, so receipts do not light up every old conversation as unread.
            migrationBuilder.Sql("""
                UPDATE participants p
                SET delivered_up_to = newest.id, read_up_to = newest.id
                FROM (SELECT conversation_id, MAX(id) AS id FROM messages GROUP BY conversation_id) newest
                WHERE p.conversation_id = newest.conversation_id;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "delivered_up_to",
                table: "participants");

            migrationBuilder.DropColumn(
                name: "read_up_to",
                table: "participants");
        }
    }
}
