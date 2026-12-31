import { renderMentions } from './mentions.js';
import type { FileChat } from './types.js';

/**
 * A comment's text as it leaves this server: mentions as names, then a line
 * saying how many pictures it has. The pictures are not served here, and a
 * comment that is only pictures has no text, so without the line it reads as
 * empty.
 */
export function commentText(c: Pick<FileChat, 'message' | 'pictures'>): string {
  const text = renderMentions(c.message);
  const count = c.pictures?.length ?? 0;
  if (count === 0) return text;
  const note =
    count === 1
      ? '[1 picture, open in Rockhopper to see it]'
      : `[${count} pictures, open in Rockhopper to see them]`;
  return text ? `${text} ${note}` : note;
}

/**
 * Comments and their replies for a resource that serves raw JSON. A picture is
 * copied field by field, so nothing the backend adds to it leaves unnoticed.
 */
export function renderCommentTree(comments: FileChat[]): FileChat[] {
  return comments.map((c) => ({
    ...c,
    message: commentText(c),
    ...(c.pictures
      ? {
          pictures: c.pictures.map(({ id, contentType, width, height }) => ({
            id,
            contentType,
            width,
            height,
          })),
        }
      : {}),
    ...(c.replies ? { replies: renderCommentTree(c.replies) } : {}),
  }));
}
