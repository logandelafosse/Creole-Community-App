// The page that holds YouTube's player in the phone's web view: YouTube's own
// script (https://developers.google.com/youtube/iframe_api_reference) and no
// more. YouTube's rules for players in apps
// (https://developers.google.com/youtube/terms/required-minimum-functionality):
// the page's address names the app, nothing lies over the player, and it is
// at least 200 points each way.
import type { YouTubeMedia } from '@kv/library';

/** What the page tells the app. */
export type PlayerWord =
  /** YouTube's player is there and draws itself from now on. */
  | 'shown'
  /** YouTube's script did not come. */
  | 'offline'
  /** YouTube won't play it here: its owner allows it on YouTube only, or it is gone. */
  | 'refused'
  /** Any other error of the player, such as an app that did not say who it is. */
  | 'broken'
  | 'fullscreen'
  | 'inline';

/** The address the player says it is on. YouTube refuses to play for an app that gives none. */
export const playerOrigin = (appId: string) => `https://${appId.toLowerCase()}`;

/** Out of sight: what plays pauses, and what is still loading doesn't start. */
export const HIDE = 'window.hide && hide(); true;';
/** Back in sight. */
export const SHOW = 'window.show && show(); true;';
export const LEAVE_FULLSCREEN = 'document.fullscreenElement && document.exitFullscreen(); true;';

/** How long YouTube's scripts may take. */
export const LOAD_MS = 20000;

// `hidden` holds a pause that came too early for the player, until it starts or the member is back.
// In a playlist the next video gets its turn when one can't play here.
const SCRIPT = `
var player, hidden = false, played = false, refused = 0;
function say(word) { window.ReactNativeWebView.postMessage(word); }
var late = setTimeout(function () { say('offline'); }, ${LOAD_MS});
function hide() {
  var state = player && player.getPlayerState ? player.getPlayerState() : -1;
  // Ended is the end, except between two videos of a playlist.
  if (state === 2 || (state === 0 && !player.getPlaylist())) return;
  hidden = true;
  if (player && player.pauseVideo) player.pauseVideo();
}
function show() { hidden = false; }
function onYouTubeIframeAPIReady() {
  clearTimeout(late);
  say('shown');
  player = new YT.Player('player', Object.assign({ width: '100%', height: '100%' }, OPTIONS, {
    events: {
      onStateChange: function (e) {
        if (e.data !== 1) return;
        if (hidden) return player.pauseVideo();
        played = true;
        refused = 0;
      },
      onError: function (e) {
        if ([100, 101, 150].indexOf(e.data) === -1) return say('broken');
        var list = player.getPlaylist && player.getPlaylist();
        refused += 1;
        if (list && refused < list.length && player.getPlaylistIndex() < list.length - 1) player.nextVideo();
        else if (!played) say('refused');
      }
    }
  }));
}
document.addEventListener('fullscreenchange', function () {
  say(document.fullscreenElement ? 'fullscreen' : 'inline');
});
`;

/** The page for one video or playlist. It plays at once: the member pressed play to get here. */
export function playerPage({ kind, id }: YouTubeMedia, origin: string): string {
  const options = {
    ...(kind === 'video' ? { videoId: id } : {}),
    playerVars: {
      ...(kind === 'playlist' ? { listType: 'playlist', list: id } : {}),
      autoplay: 1,
      playsinline: 1,
      // At the end, more from the same channel and not from anywhere.
      rel: 0,
      origin,
    },
  };
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<style>html, body { margin: 0; height: 100%; background: #000; overflow: hidden; } iframe { display: block; border: 0; }</style>
</head>
<body>
<div id="player"></div>
<script>${SCRIPT.replace('OPTIONS', JSON.stringify(options))}</script>
<script src="https://www.youtube.com/iframe_api" onerror="say('offline')"></script>
</body>
</html>`;
}
