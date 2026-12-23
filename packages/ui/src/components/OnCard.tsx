import { createContext, useContext } from 'react';

// True inside a white surface (a Card or a Sheet). There a white secondary
// button or chip wouldn't show, so they draw lavender with no shadow
// (docs/design/README.md: "Inside a card, buttons drop the shadow and use bg-muted").
const OnCardContext = createContext(false);

export const OnCardProvider = OnCardContext.Provider;

export function useOnCard(): boolean {
  return useContext(OnCardContext);
}
