import { FlashList } from '@shopify/flash-list';
import { act, render } from '@testing-library/react-native';
import { Pressable, Text, View } from 'react-native';

import {
  clippingRisks,
  smallTouchTargets,
  unlabeledControls,
} from '../../../tools/jest/a11y-helpers';

// The render helpers that every screen test runs (K100). They check what a
// screen renders, so they cover what the source audit (tools/a11y/audit.js)
// can't read.
describe('clippingRisks', () => {
  test("FlashList's own row container is not a fixed box", async () => {
    const view = await render(
      <FlashList
        data={['One', 'Two']}
        renderItem={({ item }) => <Text>{item}</Text>}
        keyExtractor={(item) => item}
      />,
    );
    await act(async () => {});
    expect(JSON.stringify(view.toJSON())).toMatch(/"index":1/);
    expect(clippingRisks(view.toJSON() as never)).toEqual([]);
  });

  test('any other fixed-height box is, even with a child placed absolutely', async () => {
    const view = await render(
      <View style={{ height: 40 }}>
        <View style={{ position: 'absolute', top: 0 }}>
          <Text>Hi</Text>
        </View>
      </View>,
    );
    expect(clippingRisks(view.toJSON() as never)).toEqual(['fixed height style']);
  });

  test('a height inside a style array counts', async () => {
    const view = await render(
      <View style={[{ padding: 4 }, { maxHeight: 80 }]}>
        <Text>Hi</Text>
      </View>,
    );
    expect(clippingRisks(view.toJSON() as never)).toEqual(['fixed height style']);
  });
});

describe('what the source audit leaves to the render helpers', () => {
  // A component of our own that renders a pressable inside: the audit sees
  // only <Row onPress>, the helpers see the pressable.
  function Row({ onPress }: { onPress: () => void }) {
    return <Pressable accessibilityRole="button" onPress={onPress} />;
  }

  test('an unnamed, small pressable inside a component of our own', async () => {
    const view = await render(<Row onPress={() => {}} />);
    expect(unlabeledControls(view.toJSON() as never)).toHaveLength(1);
    expect(smallTouchTargets(view.toJSON() as never)).toHaveLength(1);
  });

  test('a hitSlop the audit could not read, and props given by a spread', async () => {
    const slop = 0;
    const props = { accessibilityRole: 'button', accessibilityLabel: 'Go' } as const;
    const view = await render(<Pressable {...props} hitSlop={slop} onPress={() => {}} />);
    expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
    expect(smallTouchTargets(view.toJSON() as never)).toHaveLength(1);
  });
});
