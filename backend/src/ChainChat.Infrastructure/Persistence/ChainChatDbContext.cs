using ChainChat.Core.Domain;
using Microsoft.EntityFrameworkCore;

namespace ChainChat.Infrastructure.Persistence;

public class ChainChatDbContext(DbContextOptions<ChainChatDbContext> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<Conversation> Conversations => Set<Conversation>();
    public DbSet<Group> Groups => Set<Group>();
    public DbSet<Participant> Participants => Set<Participant>();
    public DbSet<Message> Messages => Set<Message>();
    public DbSet<MessageReaction> MessageReactions => Set<MessageReaction>();
    public DbSet<Payment> Payments => Set<Payment>();
    public DbSet<AnchorBatch> AnchorBatches => Set<AnchorBatch>();
    public DbSet<ChainSyncState> ChainSyncStates => Set<ChainSyncState>();
    public DbSet<ProcessedChainEvent> ProcessedChainEvents => Set<ProcessedChainEvent>();
    public DbSet<GasDrip> GasDrips => Set<GasDrip>();
    public DbSet<AdminAccount> Admins => Set<AdminAccount>();
    public DbSet<BannedUser> BannedUsers => Set<BannedUser>();
    public DbSet<AdminFunding> AdminFundings => Set<AdminFunding>();
    public DbSet<AdminAuditEntry> AdminAuditEntries => Set<AdminAuditEntry>();
    public DbSet<SystemSetting> SystemSettings => Set<SystemSetting>();
    public DbSet<Announcement> Announcements => Set<Announcement>();
    public DbSet<AssetTransfer> AssetTransfers => Set<AssetTransfer>();
    public DbSet<ExchangeWallet> ExchangeWallets => Set<ExchangeWallet>();
    public DbSet<Attachment> Attachments => Set<Attachment>();
    public DbSet<SwapOrder> SwapOrders => Set<SwapOrder>();
    public DbSet<SwapFill> SwapFills => Set<SwapFill>();

    protected override void OnModelCreating(ModelBuilder modelBuilder) =>
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(ChainChatDbContext).Assembly);

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        // Enums are stored by name so the database stays readable.
        configurationBuilder.Properties<Enum>().HaveConversion<string>().HaveMaxLength(32);
    }
}
