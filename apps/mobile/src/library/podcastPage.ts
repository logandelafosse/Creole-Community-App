// The page that holds Spotify's player in the phone's web view: Spotify's own
// script (https://developer.spotify.com/documentation/embeds/references/iframe-api)
// and no more. Spotify's rules for its player
// (https://developer.spotify.com/documentation/embeds/terms): it shows as Spotify
// made it, with nothing over it.
import type { SpotifyMedia } from '@kv/library';

import { LOAD_MS } from './playerPage';

/** The height of Spotify's player with the cover, in points: ResourceDetail leaves it that room. */
const PODCAST_HEIGHT = 352;

// `hidden` holds a pause that came too early for the player.
const SCRIPT = `
var controller, hidden = false;
function say(word) { window.ReactNativeWebView.postMessage(word); }
var late = setTimeout(function () { say('offline'); }, ${LOAD_MS});
function hide() {
  hidden = true;
  if (controller) controller.pause();
}
function show() { hidden = false; }
window.onSpotifyIframeApiReady = function (api) {
  api.createController(document.getElementById('player'), OPTIONS, function (made) {
    var ready = false;
    // Spotify's player is in the page now, and draws its own wait.
    say('shown');
    made.addListener('ready', function () {
      if (ready) return;
      ready = true;
      controller = made;
      clearTimeout(late);
      if (!hidden) made.play();
    });
    made.addListener('playback_update', function (e) {
      if (hidden && !e.data.isPaused) made.pause();
    });
  });
};
`;

/** The page for one show, which plays its newest episode, or for one episode. */
export function podcastPage({ kind, id }: SpotifyMedia): string {
  const options = { uri: `spotify:${kind}:${id}`, width: '100%', height: `${PODCAST_HEIGHT}` };
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; } iframe { display: block; border: 0; }</style>
</head>
<body>
<div id="player"></div>
<script>${SCRIPT.replace('OPTIONS', () => JSON.stringify(options))}</script>
<script src="https://open.spotify.com/embed/iframe-api/v1" onerror="say('offline')"></script>
</body>
</html>`;
}
