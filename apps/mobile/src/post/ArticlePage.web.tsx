// The publisher's site refuses to be shown in a frame, so the web build shows
// the article's preview, whose button opens the page in a new tab. This file
// also keeps the web view's package out of the web bundle.
import type { ComponentType } from 'react';

import type { ArticlePageProps } from './ArticlePage';

export const ArticlePage: ComponentType<ArticlePageProps> | null = null;
