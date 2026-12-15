// Shared shapes used across modules.

/** Something people can share, report or link to that isn't a post. */
export type SubjectRef = { type: 'article' | 'event' | 'resource'; id: string };

/** One page of a list; `cursor` is absent on the last page. */
export type Page<T> = { items: T[]; cursor?: string };
