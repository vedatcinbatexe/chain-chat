using ChainChat.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace ChainChat.Infrastructure.Messaging;

/// <summary>A member's receipt bookmarks after a change, and who should hear about it.</summary>
/// <param name="Audience">Every active member, the caller included (their other devices clear unread counts too).</param>
public sealed record ReceiptUpdate(string ConversationId, string Address, long DeliveredUpTo, long ReadUpTo, IReadOnlyList<string> Audience);

/// <summary>A member's position in a conversation, for ticks and "read by".</summary>
public sealed record MemberReceipt(string Address, long DeliveredUpTo, long ReadUpTo);

/// <summary>
/// Delivery and read receipts (SDD §6.13). Each member has two bookmarks — "delivered up to message #N" and "read up to
/// message #M" — that only move forward. Apps report them; the server stores them and tells the other members. The
/// server learns nothing new: it already knows which messages exist, and never sees their contents.
/// </summary>
public sealed class ReceiptService(ChainChatDbContext db)
{
    /// <summary>
    /// Moves the caller's bookmarks up to <paramref name="upTo"/> (a message id). <paramref name="read"/> also marks the
    /// messages as read, which implies delivered. Returns null when nothing changed.
    /// </summary>
    public async Task<ReceiptUpdate?> AdvanceAsync(string me, string conversationId, long upTo, bool read, CancellationToken ct)
    {
        var id = conversationId.ToLowerInvariant();
        var participant = await db.Participants.FirstOrDefaultAsync(p => p.ConversationId == id && p.Address == me && p.RemovedAt == null, ct)
            ?? throw new MessageRejectedException("NotAParticipant");

        // Never past the newest message, so a bookmark cannot cover messages that do not exist yet.
        var newest = await db.Messages.Where(m => m.ConversationId == id).MaxAsync(m => (long?)m.Id, ct) ?? 0;
        var target = Math.Min(upTo, newest);

        var delivered = Math.Max(participant.DeliveredUpTo, target);
        var readUpTo = read ? Math.Max(participant.ReadUpTo, target) : participant.ReadUpTo;
        if (delivered == participant.DeliveredUpTo && readUpTo == participant.ReadUpTo) return null;

        participant.DeliveredUpTo = delivered;
        participant.ReadUpTo = readUpTo;
        await db.SaveChangesAsync(ct);

        var audience = await db.Participants.AsNoTracking()
            .Where(p => p.ConversationId == id && p.RemovedAt == null)
            .Select(p => p.Address)
            .ToListAsync(ct);
        return new ReceiptUpdate(id, me, delivered, readUpTo, audience);
    }

    /// <summary>Every active member's bookmarks; null if the caller is not a member.</summary>
    public async Task<IReadOnlyList<MemberReceipt>?> ForConversationAsync(string me, string conversationId, CancellationToken ct)
    {
        var id = conversationId.ToLowerInvariant();
        var members = await db.Participants.AsNoTracking()
            .Where(p => p.ConversationId == id && p.RemovedAt == null)
            .Select(p => new MemberReceipt(p.Address, p.DeliveredUpTo, p.ReadUpTo))
            .ToListAsync(ct);
        return members.Any(m => m.Address == me) ? members : null;
    }

    /// <summary>The id of the newest message in a conversation, or 0: where a new member's bookmarks start.</summary>
    public static async Task<long> NewestMessageIdAsync(ChainChatDbContext db, string conversationId, CancellationToken ct) =>
        await db.Messages.Where(m => m.ConversationId == conversationId).MaxAsync(m => (long?)m.Id, ct) ?? 0;
}
