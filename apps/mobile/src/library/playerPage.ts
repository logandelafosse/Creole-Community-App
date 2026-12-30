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
  /** YouTube's script did not load. */
  | 'offline'
  /** YouTube can't play it here: its owner allows it on YouTube only, or it is gone. */
  | 'refused'
  | 'fullscreen'
  | 'inline';

/** The address the player says it is on. YouTube refuses to play for an app that gives none. */
export const playerOrigin = (appId: string) => `https://${appId.toLowerCase()}`;

export const PAUSE = 'window.player && player.pauseVideo && player.pauseVideo(); true;';
export const LEAVE_FULLSCREEN = 'document.exitFullscreen && document.exitFullscreen(); true;';

// In a playlist the next video gets its turn when one can't play here.
const SCRIPT = `
var player, refused = 0;
function say(word) { window.ReactNativeWebView.postMessage(word); }
function onYouTubeIframeAPIReady() {
  say('shown');
  setInterval(function () { say('dbg:t' + Math.round(player.getCurrentTime ? player.getCurrentTime() : -1) + ' ' + innerWidth + 'x' + innerHeight); }, 4000);
  player = new YT.Player('player', Object.assign({ width: '100%', height: '100%' }, OPTIONS, {
    events: {
      onStateChange: function (e) { say('dbg:state' + e.data); if (e.data === 1) refused = 0; },
      onError: function (e) {
        say('dbg:error' + e.data);
        var list = player.getPlaylist && player.getPlaylist();
        refused += 1;
        if (list && refused < list.length && player.getPlaylistIndex() < list.length - 1) player.nextVideo();
        else say('refused');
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
