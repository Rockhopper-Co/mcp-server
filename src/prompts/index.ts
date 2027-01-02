import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ApiClient } from '../api-client.js';
import { readFileChanges } from '../file-changes.js';
import { changeCountLine, changeSummarySection } from './change-sections.js';
import { quotedCommentText } from '../comment-text.js';
import { commentLocation } from '../comment-location.js';
import { formatVersion } from '../version-format.js';
import { displayUserName } from '../user-display-name.js';
import { oneLine, quoted } from '../typed-text.js';

export function registerPrompts(server: McpServer, api: ApiClient): void {
  server.registerPrompt(
    'summarize-file-changes',
    {
      title: 'Summarize Recent Changes',
      description:
        'Summarize recent version changes and unattributed edits for an enrolled file.',
      argsSchema: z.object({
        fileMsId: z.string().describe('Platform ID of the enrolled file'),
      }),
    },
    async ({ fileMsId }) => {
      // Plan 02 ruling 5 (STRICT) — a prompt is the highest-risk surface: its
      // whole product is a model narrating these rows as fact. The shared read
      // refuses (throws) before anything is assembled; a prompt has no error
      // channel but its own throw. ENG-6431 — it also routes a document to the
      // document lane instead of the spreadsheet-only one that read 0.
      const changes = await readFileChanges(api, fileMsId);
      const file = changes.file;
      const versions = await api.getFileVersions(fileMsId);

      const recentVersions = versions.slice(0, 5);
      const versionSummary = recentVersions
        .map(
          (v) =>
            `- ${formatVersion(v)}: ` +
            (v.description ? quoted(v.description) : 'No description') +
            ` (${v.createdAt})`,
        )
        .join('\n');

      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text:
                `Summarize the recent activity on the file ${quoted(file.name)}.\n\n` +
                `## Recent Versions (last ${recentVersions.length} of ${versions.length})\n${versionSummary}\n\n` +
                `${changeSummarySection(changes)}\n\n` +
                `Provide a concise summary of what has changed recently, which accounts the changes were saved under, and any notable patterns.`,
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    'pending-reviews',
    {
      title: 'Pending Reviews',
      description:
        'Show all pending review requests for the latest version of a file.',
      argsSchema: z.object({
        fileMsId: z.string().describe('Platform ID of the enrolled file'),
      }),
    },
    async ({ fileMsId }) => {
      const [file, reviews] = await Promise.all([
        api.getEnrolledFile(fileMsId),
        api.getReviewsForLatestVersion(fileMsId),
      ]);

      const reviewSummary = reviews.length
        ? reviews
            .map(
              (r) =>
                `- ${quoted(r.subject)} (status: ${r.status}, id: ${r.id})` +
                // ENG-4384 — the twin of the `get_reviews` expression, and
                // the reason the helper is shared rather than copied. The
                // segment is still OMITTED for a genuinely absent requester;
                // a requester who exists but carries no name says `Unknown`,
                // because dropping the segment there would state that nobody
                // asked for the review — a different falsehood.
                (r.requester
                  ? ` — requested by ${oneLine(displayUserName(r.requester) ?? 'Unknown')}`
                  : '') +
                (r.description ? `\n  Description: ${quoted(r.description)}` : ''),
            )
            .join('\n')
        : 'No reviews found for the latest version.';

      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text:
                `Show me the status of all review requests for ${quoted(file.name)}.\n\n` +
                `## Reviews on Latest Version\n${reviewSummary}\n\n` +
                `Summarize the review status: how many are pending, approved, or need attention?`,
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    'unresolved-comments',
    {
      title: 'Unresolved Comments',
      description: 'List all unresolved comments on a file for follow-up.',
      argsSchema: z.object({
        fileMsId: z.string().describe('Platform ID of the enrolled file'),
      }),
    },
    async ({ fileMsId }) => {
      const [file, comments] = await Promise.all([
        api.getEnrolledFile(fileMsId),
        api.getFileComments(fileMsId),
      ]);

      const unresolved = comments.filter((c) => !c.resolved);
      const commentSummary = unresolved.length
        ? unresolved
            .map((c) => {
              const author = c.authorName || c.authorEmail || 'Unknown';
              const cell = commentLocation(c, file.fileType);
              const replyCount = c.replies?.length || 0;
              return oneLine(
                `- **${author}**${cell}: ${quotedCommentText(c)}` +
                  ` (${c.createdAt})` +
                  (replyCount ? ` — ${replyCount} replies` : ''),
              );
            })
            .join('\n')
        : 'All comments are resolved!';

      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text:
                `List all unresolved comments on ${quoted(file.name)} that need follow-up.\n\n` +
                `## Unresolved Comments (${unresolved.length} of ${comments.length} total)\n${commentSummary}\n\n` +
                `Prioritize these comments by urgency and suggest next steps for each.`,
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    'file-overview',
    {
      title: 'File Overview',
      description:
        'Get a comprehensive overview of an enrolled file — versions, comments, reviews, and changes.',
      argsSchema: z.object({
        fileMsId: z.string().describe('Platform ID of the enrolled file'),
      }),
    },
    async ({ fileMsId }) => {
      // Plan 02 ruling 5 (STRICT) — this prompt reports a change COUNT, which
      // is the same factual claim in one number instead of many rows, so the
      // shared read refuses first. ENG-6431 — and routes by file type.
      const changes = await readFileChanges(api, fileMsId);
      const file = changes.file;
      const [versions, comments] = await Promise.all([
        api.getFileVersions(fileMsId),
        api.getFileComments(fileMsId),
      ]);

      const latestVersion = versions[0];
      let reviews: Awaited<
        ReturnType<typeof api.getReviewsForLatestVersion>
      > = [];
      if (latestVersion) {
        reviews = await api.getReviewsForVersion(latestVersion.internalId);
      }

      const unresolvedComments = comments.filter((c) => !c.resolved);
      // Backend's ReviewRequestStatus enum is uppercase (PENDING/APPROVED/CANCELLED).
      // Prior code compared against lowercase 'approved' and a nonexistent 'rejected',
      // so APPROVED + CANCELLED reviews were silently classified as pending (sibling
      // of KI-099). Match positive intent — "pending = PENDING" — with defensive
      // .toUpperCase() so the check survives future backend casing flips.
      const pendingReviews = reviews.filter(
        (r) => r.status?.toUpperCase() === 'PENDING',
      );

      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text:
                `Give me a comprehensive overview of ${quoted(file.name)}.\n\n` +
                `## File Info\n` +
                `- Type: ${file.fileType}\n` +
                `- Platform ID: ${file.platformId}\n` +
                `- Uncommitted changes: ${file.hasUncommittedChanges ? 'Yes' : 'No'}\n\n` +
                `## Versions: ${versions.length} total\n` +
                (latestVersion
                  ? `Latest: ${formatVersion(latestVersion)} (${latestVersion.createdAt})\n`
                  : 'No versions yet.\n') +
                `\n## Comments: ${comments.length} total, ${unresolvedComments.length} unresolved\n` +
                `## Reviews: ${reviews.length} total, ${pendingReviews.length} pending\n` +
                `${changeCountLine(changes)}\n\n` +
                `Provide a status report highlighting anything that needs attention.`,
            },
          },
        ],
      };
    },
  );
}
