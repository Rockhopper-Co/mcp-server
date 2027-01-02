import { renderMentions } from './mentions.js';
import type { FileChat } from './types.js';
import { quoted } from './typed-text.js';

type CommentBody = Pick<FileChat, 'message' | 'pictures'>;

/**
 * How many pictures a comment has, or nothing. The pictures are not served
 * here, and a comment that is only pictures has no text, so without this it
 * reads as empty.
 */
function pictureNote(c: CommentBody): string {
  const count = c.pictures?.length ?? 0;
  if (count === 0) return '';
  return count === 1
    ? '[1 picture, open in Rockhopper to see it]'
    : `[${count} pictures, open in Rockhopper to see them]`;
}

/** A comment's text for a JSON field: mentions as names, then its pictures. */
function commentText(c: CommentBody): string {
  return [renderMentions(c.message), pictureNote(c)].filter(Boolean).join(' ');
}

/**
 * The same for a line of an answer. The person's text is one quoted value, and
 * the picture note, which is the server's own, stands outside the quotes.
 */
export function quotedCommentText(c: CommentBody): string {
  const text = renderMentions(c.message);
  const note = pictureNote(c);
  if (!text && note) return note;
  return [quoted(text), note].filter(Boolean).join(' ');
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
