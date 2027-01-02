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

## Auto Next

In a karaoke stream (歌枠) with timestamps, the video jumps to the next song
when a song ends and talk begins. These lines count as talk, not as songs:

- Lines that say so, such as 雑談 or 選曲理由
- Lines under a heading such as 曲間トーク
- Lines without an artist, when songs are written as "Song / Artist".
  Numbered lines, such as "M08. Song", still count as songs

AUTO turns this on or off for the current video. It starts on when the title
contains 歌枠, and off otherwise.

The end of a song is guessed from the sound, so a jump can come early, late or
not at all. AUTO is tested only in Chrome, and hidden in browsers that cannot
capture a video's sound, such as Safari.

## Installation

Install
[youtube-time-saver.user.js](https://github.com/oooooooo/youtube-time-saver.user.js/raw/main/youtube-time-saver.user.js)
with a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/).

## License

MIT
