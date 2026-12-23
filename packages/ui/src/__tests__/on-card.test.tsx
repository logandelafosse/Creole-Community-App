import { render, screen } from '@testing-library/react-native';

import { Button, Card, Chip, PortalHost, Sheet } from '../native';

// Inside a white card a white secondary button or chip doesn't show, so the
// kit draws them lavender (bg-muted) with no shadow there (docs/design/README.md).
const classes = (name: string) =>
  String(screen.getByRole(/button|checkbox/, { name }).props.className);
const shadow = (name: string) => screen.getByRole(/button|checkbox/, { name }).props.style;

describe('controls on a card', () => {
  test('a secondary Button on the ground stays white with a shadow', async () => {
    await render(<Button variant="secondary" label="Leave" onPress={() => {}} />);
    expect(classes('Leave')).toContain('bg-card ');
    expect(shadow('Leave')).toBeDefined();
  });

  test('a secondary Button inside a Card is lavender with no shadow', async () => {
    await render(
      <Card>
        <Button variant="secondary" label="Leave" onPress={() => {}} />
      </Card>,
    );
    expect(classes('Leave')).toContain('bg-muted dark:bg-muted-dark');
    expect(classes('Leave')).not.toContain('bg-card');
    expect(shadow('Leave')).toBeUndefined();
  });

  test('other Button variants inside a Card keep their look', async () => {
    await render(
      <Card>
        <Button label="Join" onPress={() => {}} />
      </Card>,
    );
    expect(classes('Join')).toContain('bg-primary ');
  });

  test('an unselected Chip inside a Card is lavender with no shadow; a selected one stays selected', async () => {
    await render(
      <Card>
        <Chip label="Everyone" selected={false} onPress={() => {}} />
        <Chip label="Nobody" selected onPress={() => {}} />
      </Card>,
    );
    expect(classes('Everyone')).toContain('bg-muted dark:bg-muted-dark');
    expect(shadow('Everyone')).toBeUndefined();
    expect(classes('Nobody')).toContain('bg-selected ');
  });

  test('a secondary Button in a Sheet is lavender too', async () => {
    await render(
      <>
        <Sheet open onOpenChange={() => {}} title="Language">
          <Button variant="secondary" label="Close" onPress={() => {}} />
        </Sheet>
        <PortalHost />
      </>,
    );
    expect(classes('Close')).toContain('bg-muted dark:bg-muted-dark');
  });
});
