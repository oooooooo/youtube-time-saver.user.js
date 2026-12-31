# YouTube Time Saver

A userscript that plays YouTube videos at 3.0x, except for music at 1.0x.

## Music Detection

A video is considered music if it meets **any** of the following criteria:

1. **Title contains one of these keywords:**
   - MV
   - カラオケ / karaoke
   - 歌ってみた
   - 歌枠
   - 3D LIVE / 3Dライブ / 2D LIVE / 2Dライブ

2. **Duration is 6 minutes or less**
   - Exception: YouTube Shorts are always played at the default speed

## Default Speed

Right-click a speed button to make its speed the default.
The default is remembered across visits.

## Timestamps

![A list of timestamps in a comment or the description becomes a TIMESTAMPS
list. The video jumps to the START line automatically, clicking a line jumps
to it, and NEXT jumps to the next line.](docs/timestamps.png)

## Installation

Install
[youtube-time-saver.user.js](https://github.com/oooooooo/youtube-time-saver.user.js/raw/main/youtube-time-saver.user.js)
with a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/).

## License

MIT
