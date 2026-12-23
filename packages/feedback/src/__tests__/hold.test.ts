import { dropHeldFeedback, heldFeedback, holdFeedback, newFeedback } from '../index';
import { idMaker } from './fakes';

const item = newFeedback({ kind: 'problem', text: 'The feed is blank' }, idMaker());

afterEach(() => dropHeldFeedback());

test('the held item is only given back to the account that wrote it', () => {
  holdFeedback('a1', item);
  expect(heldFeedback('a1')).toBe(item);
  expect(heldFeedback('a2')).toBeNull();
  expect(heldFeedback(null)).toBeNull();
});

test('a visitor holds an item of their own, and dropping it forgets it', () => {
  holdFeedback(null, item);
  expect(heldFeedback(null)).toBe(item);
  expect(heldFeedback('a1')).toBeNull();
  dropHeldFeedback();
  expect(heldFeedback(null)).toBeNull();
});
