import { err, ok, type Client } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ClaimPage } from '@/actor/ClaimPage';
import { ClaimsQueue } from '@/moderation/ClaimsQueue';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: (purpose: string) => mockPick(purpose),
  uploadFromDevice: (_client: unknown, uri: string, purpose: string) => mockUpload(uri, purpose),
}));

type Rpc = (name: string, args: Record<string, unknown>) => unknown;

const pageRow = {
  actor_id: 'p1',
  kind: 'page',
  name: 'Café Kréyòl',
  avatar_media_id: null,
  bio: null,
  place: null,
  languages: null,
  kv_level: null,
  description: null,
  organization_type: 'food',
  contact: {},
  links: [],
  hours: null,
  claimed: false,
};

function fakeClient(rpc: Rpc, views: Record<string, () => unknown[]> = {}) {
  const client = {
    rpc: jest.fn(async (name: string, args: Record<string, unknown>) => rpc(name, args)),
    view: jest.fn(async (name: string) => ok(views[name]?.() ?? [])),
    storage: {
      signedUrl: jest.fn(async (_b: string, path: string) => ok(`https://signed/${path}`)),
    },
  };
  return { client: client as unknown as Client, rpc: client.rpc };
}

beforeEach(() => {
  mockPick.mockReset();
  mockUpload.mockReset();
});

describe('ClaimPage', () => {
  test('sends the proof with uploaded claim photos, then shows the claim waiting', async () => {
    const { client, rpc } = fakeClient(() => ok('c1'), { actor_view: () => [pageRow] });
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('m1'));
    const view = await render(<ClaimPage client={client} pageId="p1" />);
    await fireEvent.changeText(await screen.findByTestId('claim-proof'), ' I run the café ');
    await fireEvent.press(screen.getByTestId('claim-add-photo'));
    expect(mockPick).toHaveBeenCalledWith('claim');
    expect(await screen.findByLabelText('Photo 1')).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByTestId('claim-send'));
    expect(mockUpload).toHaveBeenCalledWith('file:///a.jpg', 'claim');
    expect(rpc).toHaveBeenCalledWith('submit_claim', {
      page: 'p1',
      proof_text: 'I run the café',
      media_ids: ['m1'],
    });
    expect(await screen.findByText(/waiting for a moderator/)).toBeTruthy();
    expect(screen.queryByTestId('claim-send')).toBeNull();
  });

  test('a retry after a refused claim sends the photos already uploaded', async () => {
    const { client, rpc } = fakeClient(
      jest.fn().mockReturnValueOnce(err('retry')).mockReturnValue(ok('c1')),
      { actor_view: () => [pageRow] },
    );
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('m1'));
    await render(<ClaimPage client={client} pageId="p1" />);
    await fireEvent.changeText(await screen.findByTestId('claim-proof'), 'Mine');
    await fireEvent.press(screen.getByTestId('claim-add-photo'));
    await fireEvent.press(await screen.findByTestId('claim-send'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('claim-send'));
    expect(await screen.findByText(/waiting for a moderator/)).toBeTruthy();
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenLastCalledWith(
      'submit_claim',
      expect.objectContaining({ media_ids: ['m1'] }),
    );
  });

  test('asks for the proof before sending anything', async () => {
    const { client, rpc } = fakeClient(() => ok('c1'), { actor_view: () => [pageRow] });
    await render(<ClaimPage client={client} pageId="p1" />);
    await fireEvent.press(await screen.findByTestId('claim-send'));
    expect(await screen.findByText('Say how you are connected to this page.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });

  test('shows a refusal in plain words', async () => {
    const { client } = fakeClient(() => err('conflict'), { actor_view: () => [pageRow] });
    await render(<ClaimPage client={client} pageId="p1" />);
    await fireEvent.changeText(await screen.findByTestId('claim-proof'), 'Mine');
    await fireEvent.press(screen.getByTestId('claim-send'));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('a rejected claim shows the note and offers a new claim', async () => {
    const { client } = fakeClient(() => ok('c2'), {
      actor_view: () => [pageRow],
      my_claims: () => [{ claim_id: 'c1', state: 'rejected', note: 'Send a photo of the sign.' }],
    });
    await render(<ClaimPage client={client} pageId="p1" />);
    expect(await screen.findByText('Send a photo of the sign.')).toBeTruthy();
    expect(screen.getByText(/was not approved/)).toBeTruthy();
    expect(screen.getByTestId('claim-send')).toBeTruthy();
  });

  test('a managed page offers no claim', async () => {
    const { client } = fakeClient(() => ok('c1'), {
      actor_view: () => [{ ...pageRow, claimed: true }],
    });
    await render(<ClaimPage client={client} pageId="p1" />);
    expect(await screen.findByText('This page already has a manager.')).toBeTruthy();
    expect(screen.queryByTestId('claim-send')).toBeNull();
  });
});

const claimRow = (id: string, page: string, next: string | null = null) => ({
  claim_id: id,
  page_id: page,
  page_name: `Page ${page}`,
  claimant_actor_id: 'a1',
  claimant_name: 'Ada',
  proof_text: `Proof ${id}`,
  proof_media_ids: ['m1'],
  created_at: '2026-12-18T10:00:00Z',
  next_cursor: next,
});

describe('ClaimsQueue', () => {
  test('lists claims with proof and photos, and approving removes the claims for that page', async () => {
    const { client, rpc } = fakeClient(
      (name) =>
        name === 'list_claims'
          ? ok([claimRow('c1', 'p1'), claimRow('c2', 'p1'), claimRow('c3', 'p2')])
          : ok(null),
      {
        media_view: () => [
          { media_id: 'm1', purpose: 'claim', bucket: 'claims', path: 'a/m1', width: 1, height: 1 },
        ],
      },
    );
    const onOpenPage = jest.fn();
    const view = await render(<ClaimsQueue client={client} onOpenPage={onOpenPage} />);
    expect(await screen.findByText('Proof c1')).toBeTruthy();
    expect(screen.getAllByText('Claimed by Ada')).toHaveLength(3);
    await waitFor(() => expect(screen.getAllByLabelText('Photo 1')).toHaveLength(3));
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getAllByRole('button', { name: 'Page p1' })[0]!);
    expect(onOpenPage).toHaveBeenCalledWith('p1');
    await fireEvent.press(screen.getByLabelText('Approve the claim for Page p2'));
    expect(rpc).toHaveBeenCalledWith('decide_claim', { claim: 'c3', approve: true });
    await waitFor(() => expect(screen.queryByText('Proof c3')).toBeNull());
    expect(screen.getByText(/Decision saved/)).toBeTruthy();
    const notes = screen.getAllByLabelText('Note to the claimant (optional)');
    await fireEvent.changeText(notes[0]!, ' Not enough ');
    await fireEvent.press(screen.getAllByTestId('claim-approve')[0]!);
    expect(rpc).toHaveBeenLastCalledWith('decide_claim', {
      claim: 'c1',
      approve: true,
      note: 'Not enough',
    });
    await waitFor(() => expect(screen.queryAllByTestId('claim-row')).toHaveLength(0));
  });

  test('rejects with the reason shown when it fails, and shows more claims', async () => {
    let page = 0;
    const { client } = fakeClient((name, args) => {
      if (name === 'decide_claim') return err('already_decided');
      page += 1;
      return ok(args.cursor ? [claimRow('c2', 'p2')] : [claimRow('c1', 'p1', 'k')]);
    });
    await render(<ClaimsQueue client={client} onOpenPage={jest.fn()} />);
    await fireEvent.press(await screen.findByTestId('claim-reject'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show more claims' }));
    expect(await screen.findByText('Proof c2')).toBeTruthy();
    expect(page).toBe(2);
  });

  test('more claims that fail to load say why, keep the list, and load on the next press', async () => {
    const pages = [ok([claimRow('c1', 'p1', 'k')]), err('network'), ok([claimRow('c2', 'p2')])];
    const { client } = fakeClient(() => pages.shift());
    await render(<ClaimsQueue client={client} onOpenPage={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more claims' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.getByText('Proof c1')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show more claims' }));
    expect(await screen.findByText('Proof c2')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a note that is too long is marked on the field and not sent', async () => {
    const { client, rpc } = fakeClient(() => ok([claimRow('c1', 'p1')]));
    await render(<ClaimsQueue client={client} onOpenPage={jest.fn()} />);
    await fireEvent.changeText(
      await screen.findByLabelText('Note to the claimant (optional)'),
      'a'.repeat(1001),
    );
    await fireEvent.press(screen.getByTestId('claim-reject'));
    expect(await screen.findByText(/Keep it under 1000 characters/)).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('decide_claim', expect.anything());
  });

  test('a member who is not a moderator sees the refusal', async () => {
    const { client } = fakeClient(() => err('forbidden'));
    await render(<ClaimsQueue client={client} onOpenPage={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test('an empty queue says so', async () => {
    const { client } = fakeClient(() => ok([]));
    await render(<ClaimsQueue client={client} onOpenPage={jest.fn()} />);
    expect(await screen.findByText('No claims are waiting.')).toBeTruthy();
  });
});
