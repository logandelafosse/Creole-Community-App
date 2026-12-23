import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The type scale in tailwind.config.js. tailwind-merge only knows Tailwind's
// own sizes, so without this it reads text-body as a colour and a tone's
// colour class removes it.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['caption', 'label', 'body', 'title', 'heading', 'display'] }],
    },
  },
});

// Joins class names and lets later Tailwind classes win over earlier ones.
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
