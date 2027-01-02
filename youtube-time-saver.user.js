// ==UserScript==
// @name         YouTube Time Saver
// @namespace    https://github.com/oooooooo/youtube-time-saver.user.js
// @version      2.5.0
// @description  Speeds up videos except for music. You can also adjust the speed manually.
// @author       ooooooooo
// @match        https://www.youtube.com/*
// @run-at       document-start
// @updateURL    https://github.com/oooooooo/youtube-time-saver.user.js/raw/main/youtube-time-saver.user.js
// @downloadURL  https://github.com/oooooooo/youtube-time-saver.user.js/raw/main/youtube-time-saver.user.js
// @supportURL   https://github.com/oooooooo/youtube-time-saver.user.js
// @grant        none
// ==/UserScript==

(() => {
	const MUSIC_TITLE_PATTERNS = [
		/カラオケ|karaoke|歌枠|歌ってみた/i,
		/\bMV\b/i,
		// Only spaces may come between: "3D.*LIVE" also matches "3Dコラボ #hololive".
		/[23]D\s*(LIVE|ライブ)/i,
	];

	const KARAOKE_STREAM_TITLE = "歌枠";
	const MAX_SLOW_DURATION_SEC = 6 * 60;
	const RATE_SLOW = 1.0;
	const RATE_MID = 2.5;
	const RATE_FAST = 3.0;
	const RATE_FASTER = 3.5;
	const BUTTON_RATES = [RATE_SLOW, RATE_MID, RATE_FAST, RATE_FASTER];
	const STORAGE_KEY = "youtube-time-saver-default-rate";
	const CONTAINER_ID = "youtube-time-saver-buttons";
	const BTN_CLASS = "youtube-time-saver-btn";
	const AUTO_RETRY_COUNT = 15;
	const AUTO_RETRY_INTERVAL_MS = 120;
	const ENFORCE_MS = 2000;
	const TIMESTAMPS_BTN_ID = "youtube-time-saver-timestamps-btn";
	const TIMESTAMPS_PANEL_ID = "youtube-time-saver-timestamps-panel";
	const NEXT_BTN_ID = "youtube-time-saver-next-btn";
	const AUTO_NEXT_BTN_ID = "youtube-time-saver-auto-next-btn";
	// Right after NEXT jumps to a line, the video is at that line's time or a
	// little past it, so a line this close is the current one, not the next.
	const NEXT_MIN_GAP_SEC = 1;
	const HOVER_CLOSE_DELAY_MS = 300;
	const TIME_CLASS = "youtube-time-saver-time";
	const MIN_SETLIST_ENTRIES = 3;
	// Top comments come back in a slightly different order on every request,
	// so the setlist is not always on the first page.
	const MAX_COMMENT_PAGES = 5;
	// Setlist comments put the time at the start ("00:22:32 Song / Artist") or
	// in a tab-separated column ("1\tSong\tArtist\t0:10:21").
	// Minutes and seconds must be below 60, except for minutes without hours
	// ("75:30"), which some viewers write for long streams.
	const TIMESTAMP_RE =
		/(?<![\d:])((?:\d{1,2}:[0-5]\d|\d{1,3}):[0-5]\d)(?![\d:])/;
	const TRACK_NUMBER_RE = /^\d+[.)]?$/;
	// Some setlists put the song on the line after the time ("0, 1:56" then
	// "声入り"), which leaves only a track number or nothing as the title.
	const MAX_SHORT_TITLE_LENGTH = 3;
	// Viewers often post just the start time ("0:17") as a comment.
	const TIMESTAMP_ONLY_RE = new RegExp(`^${TIMESTAMP_RE.source}$`);
	// A time next to a date ("5/20(水) 18:00", "2026/6/11", "6月17日") is a clock
	// time, e.g. in pasted news headlines, not a position in the video. A bare
	// "1/2" is not a date because it can be a song title.
	const DATE_RE =
		/\d{1,2}\/\d{1,2}\s*[(（][日月火水木金土]|\d{4}\/\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}日/;
	// Lines such as "00:09:18 START", "00:01:05 配信開始" or "1:56 声入り" (the
	// streamer's voice comes in) mark the start.
	const START_TITLE_RE = /start|開始|スタート|声入り/i;
	// Setlists that write songs as "Song / Artist" do so for nearly every song,
	// so their other lines are talk. Talk can outnumber the songs.
	const MIN_ARTIST_SHARE = 1 / 3;
	const NUMBERED_RE = /^M?\d{1,3}[.),]/;
	const TALK_HEADING_RE = /トーク|雑談/;
	// Some setlists also have lines for the talk between songs.
	const TALK_TITLE_RE = new RegExp(
		`${TALK_HEADING_RE.source}|選曲理由|曲終了|歌い終え|告知|宣伝`,
	);
	// The end of a song is found by sound: backing music plays all the time,
	// while talk drops in level between words. The numbers were measured on
	// 52 songs of three karaoke streams.
	const SOUND_CHECK_INTERVAL_MS = 1000;
	const SOUND_SAMPLE_RATE = 8000;
	// The analyser's buffer, a power of two that holds more than one interval.
	const SOUND_BUFFER_SAMPLES = 16384;
	const SOUND_FRAME_SAMPLES = 400;
	const TALK_WINDOW_FRAMES = (15 * SOUND_SAMPLE_RATE) / SOUND_FRAME_SAMPLES;
	// 12 dB below the mean.
	const QUIET_POWER_RATIO = 10 ** (-12 / 10);
	const TALK_QUIET_SHARE = 0.35;
	// The streamer often still talks when a line starts.
	const MIN_SONG_SEC = 30;
	// Used only when the page has no ytcfg, e.g. before YouTube finishes booting.
	const SOURCE_LOCATION_RE = /([^\s()/]+:\d+):\d+/;
	const FALLBACK_INNERTUBE_CONTEXT = {
		client: { clientName: "WEB", clientVersion: "2.20261029.11.00" },
	};

	let defaultRate = loadDefaultRate();
	let currentRate = defaultRate;
	let manualOverride = false;
	let enforceUntil = 0;
	// True from a navigation until the auto rate for the new video is chosen.
	// Rate changes in that window come from YouTube loading the video.
	let autoPending = false;
	let autoTimer = null;
	let lastVideoId = null;
	let timestampsVideoId = null;
	let timestampsRequest = 0;
	let timestampEntries = [];
	// What the user clicked for this video; null follows the title.
	let autoNextChoice = null;
	let soundContext = null;
	let soundCapture = null;
	let soundPowers = [];
	const hooked = new WeakSet();

	const style = `
    #${CONTAINER_ID} {
      display: flex;
      gap: 6px;
      align-items: center;
      margin-left: 10px;
      position: relative;
    }
    .${BTN_CLASS} {
      font-family: "Roboto", Arial, sans-serif;
      font-size: 13px;
      padding: 6px 8px;
      border-radius: 12px;
      border: 1px solid rgba(255,255,255,0.1);
      background: rgba(255,255,255,0.08);
      color: #fff;
      cursor: pointer;
      user-select: none;
    }
    .${BTN_CLASS}:hover { background: rgba(255,255,255,0.15); }
    .${BTN_CLASS}.active {
      background: rgba(255,255,255,0.22);
      border-color: rgba(255,255,255,0.25);
      font-weight: bold;
    }
    #${TIMESTAMPS_PANEL_ID} {
      position: absolute;
      top: calc(100% + 6px);
      left: 0;
      z-index: 9999;
      width: max-content;
      min-width: 280px;
      max-width: min(720px, calc(100vw - 32px));
      max-height: 70vh;
      overflow-y: auto;
      padding: 6px;
      border-radius: 12px;
      background: #212121;
      box-shadow: 0 4px 16px rgba(0,0,0,0.5);
    }
    #${TIMESTAMPS_PANEL_ID}[hidden] { display: none; }
    #${TIMESTAMPS_PANEL_ID} button {
      display: block;
      width: 100%;
      padding: 6px 8px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: #fff;
      font-family: "Roboto", Arial, sans-serif;
      font-size: 13px;
      text-align: left;
      cursor: pointer;
    }
    #${TIMESTAMPS_PANEL_ID} button:hover { background: rgba(255,255,255,0.15); }
    #${TIMESTAMPS_PANEL_ID} .${TIME_CLASS} { color: rgba(255,255,255,0.5); }
  `;

	function loadDefaultRate() {
		try {
			const rate = Number.parseFloat(localStorage.getItem(STORAGE_KEY));
			if (BUTTON_RATES.includes(rate)) return rate;
		} catch {
			// localStorage can be blocked; fall back to the built-in default.
		}
		return RATE_FAST;
	}

	function saveDefaultRate(rate) {
		defaultRate = rate;
		try {
			localStorage.setItem(STORAGE_KEY, String(rate));
		} catch {
			// Keep the default for this page even if it cannot be persisted.
		}
	}

	function injectStyle() {
		if (!document.getElementById("youtube-time-saver-style")) {
			const s = document.createElement("style");
			s.id = "youtube-time-saver-style";
			s.textContent = style;
			document.head.appendChild(s);
		}
	}

	function isShorts() {
		return location.pathname.startsWith("/shorts/");
	}

	function parseDuration(text) {
		if (!text) return null;
		const parts = text.trim().split(":").map(Number);
		if (parts.length === 2) return parts[0] * 60 + parts[1];
		if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
		return null;
	}

	// On Shorts the watch player stays in the page, hidden, so the Shorts
	// player is looked up first there.
	function mainVideo() {
		const selector = isShorts()
			? "#shorts-player video"
			: "#movie_player video";
		return document.querySelector(selector) ?? document.querySelector("video");
	}

	// The player API knows which video it has loaded, unlike the page title,
	// which can still show the previous video right after navigation.
	function loadedVideoInfo() {
		const player = document.getElementById("movie_player");
		const data = player?.getVideoData?.();
		if (!data?.video_id || data.video_id !== getVideoId()) return null;
		const duration = player.getDuration?.();
		return {
			title: data.title ?? "",
			duration: duration > 0 ? duration : null,
		};
	}

	function durationSecondsTrusted() {
		const v = mainVideo();
		if (v?.duration > 0) return v.duration;

		const ui = parseDuration(
			document.querySelector(".ytp-time-duration")?.textContent,
		);
		return ui > 0 ? ui : null;
	}

	const TITLE_SELECTORS = [
		"#title h1 yt-formatted-string",
		"ytd-watch-metadata h1 yt-formatted-string",
		"#above-the-fold #title yt-formatted-string",
		"h1.title yt-formatted-string",
		"#title h1",
		"h1.title",
	];

	function getWatchTitle() {
		for (const sel of TITLE_SELECTORS) {
			const el = document.querySelector(sel);
			const t = el?.textContent?.trim();
			if (t) return el.textContent;
		}
		return "";
	}

	function isMusicTitle(title) {
		return MUSIC_TITLE_PATTERNS.some((pattern) => pattern.test(title));
	}

	function getVideoId() {
		const params = new URLSearchParams(location.search);
		return params.get("v") || location.pathname;
	}

	// info comes from the player API; without it, fall back to the page.
	function computeAutoRate(info) {
		const title = info ? info.title : getWatchTitle();
		const sec = info?.duration ?? durationSecondsTrusted();

		if (isMusicTitle(title)) return RATE_SLOW;
		if (sec != null && sec <= MAX_SLOW_DURATION_SEC) return RATE_SLOW;
		return defaultRate;
	}

	function autoSetSpeed(retryCount = 0) {
		clearTimeout(autoTimer);
		const videoId = getVideoId();
		if (videoId !== lastVideoId) {
			lastVideoId = videoId;
			manualOverride = false;
			autoPending = true;
		}
		if (manualOverride) return;

		if (isShorts()) {
			autoPending = false;
			setPlaybackRate(defaultRate, false);
			return;
		}

		const info = loadedVideoInfo();
		// Wait until the player reports this video and its duration. If the
		// player API never does, the page title is used after the retries.
		if (info?.duration == null && retryCount < AUTO_RETRY_COUNT) {
			autoTimer = setTimeout(
				() => autoSetSpeed(retryCount + 1),
				AUTO_RETRY_INTERVAL_MS,
			);
			return;
		}

		autoPending = false;
		setPlaybackRate(computeAutoRate(info), false);
	}

	function syncVideosFromCurrentRate() {
		for (const v of document.querySelectorAll("video")) {
			if (Math.abs(v.playbackRate - currentRate) > 0.001) {
				v.playbackRate = currentRate;
			}
		}
	}

	function updateButtonStates(rate) {
		for (const b of document.querySelectorAll(`.${BTN_CLASS}[data-rate]`)) {
			const r = Number.parseFloat(b.dataset.rate);
			b.classList.toggle("active", r === rate);
		}
	}

	function setPlaybackRate(rate, isManual = true) {
		if (isManual) {
			manualOverride = true;
			autoPending = false;
		}
		currentRate = rate;
		enforceUntil = Date.now() + ENFORCE_MS;
		syncVideosFromCurrentRate();
		queueMicrotask(syncVideosFromCurrentRate);
		updateButtonStates(rate);
	}

	function createButtons() {
		if (document.getElementById(CONTAINER_ID)) return;

		const logo = document.querySelector("#logo");
		if (!logo?.parentElement) return;

		const container = document.createElement("div");
		container.id = CONTAINER_ID;

		function addButton(label) {
			const b = document.createElement("button");
			b.className = BTN_CLASS;
			b.textContent = label;
			container.appendChild(b);
			return b;
		}

		for (const rate of BUTTON_RATES) {
			const b = addButton(`x${rate.toFixed(1)}`);
			b.dataset.rate = String(rate);
			b.onclick = () => setPlaybackRate(rate);
			b.oncontextmenu = (e) => {
				e.preventDefault();
				saveDefaultRate(rate);
				setPlaybackRate(rate);
			};
		}

		const timestampsBtn = addButton("TIMESTAMPS");
		timestampsBtn.id = TIMESTAMPS_BTN_ID;
		timestampsBtn.hidden = true;

		const nextBtn = addButton("NEXT");
		nextBtn.id = NEXT_BTN_ID;
		nextBtn.hidden = true;
		nextBtn.onclick = seekToNextTimestamp;
		// The next line depends on the current position, so the tooltip is
		// worked out when the pointer arrives rather than when the list loads.
		nextBtn.addEventListener("mouseenter", () => {
			const next = nextTimestamp();
			nextBtn.title = next
				? [next.time, next.title].filter(Boolean).join(" ")
				: "";
		});

		const autoNextBtn = addButton("AUTO");
		autoNextBtn.id = AUTO_NEXT_BTN_ID;
		autoNextBtn.title = "Jump to the next song when a song ends";
		autoNextBtn.hidden = true;
		autoNextBtn.onclick = () => {
			autoNextChoice = !autoNextOn();
			renderAutoNext();
		};

		const panel = document.createElement("div");
		panel.id = TIMESTAMPS_PANEL_ID;
		panel.hidden = true;
		container.appendChild(panel);

		let closeTimer = null;
		const open = () => {
			clearTimeout(closeTimer);
			panel.hidden = false;
		};
		// The delay lets the pointer cross the gap between the button and the
		// list without closing it.
		const closeSoon = () => {
			clearTimeout(closeTimer);
			closeTimer = setTimeout(() => {
				panel.hidden = true;
			}, HOVER_CLOSE_DELAY_MS);
		};
		timestampsBtn.addEventListener("mouseenter", open);
		timestampsBtn.addEventListener("mouseleave", closeSoon);
		panel.addEventListener("mouseenter", open);
		panel.addEventListener("mouseleave", closeSoon);
		// Clicking only opens, so a click on the button after a hover does not
		// close the list. Touch screens have no hover and rely on this.
		timestampsBtn.onclick = open;

		logo.parentElement.insertBefore(container, logo.nextSibling);
		renderTimestamps();
		setPlaybackRate(currentRate, false);
	}

	function parseTimestamp(text) {
		return text.split(":").reduce((sec, part) => sec * 60 + Number(part), 0);
	}

	function setlistTitle(fields) {
		const rest = fields.filter(Boolean);
		if (rest.length > 1 && TRACK_NUMBER_RE.test(rest[0])) rest.shift();
		return rest.join(" / ");
	}

	// In a tab-separated line the song title can look like a time ("4:33"),
	// so a time that fills the first or last column wins over one found
	// elsewhere in the line.
	function splitSetlistLine(line) {
		const fields = line.split("\t").map((f) => f.trim());
		for (const i of [0, fields.length - 1]) {
			const m = fields[i].match(TIMESTAMP_ONLY_RE);
			if (m) return { time: m[1], rest: fields.filter((_, j) => j !== i) };
		}
		const m = line.match(TIMESTAMP_RE);
		if (!m) return null;
		const rest = line.replace(TIMESTAMP_RE, "\t").split("\t");
		return { time: m[1], rest: rest.map((f) => f.trim()) };
	}

	function appendNextLineToShortTitle(title, nextLine = "") {
		const next = nextLine.trim();
		if ([...title].length > MAX_SHORT_TITLE_LENGTH) return title;
		if (!next || TIMESTAMP_RE.test(next)) return title;
		return title ? `${title} ${next}` : next;
	}

	function hasArtist(entry) {
		return /[/／]/.test(entry.title);
	}

	// A numbered line can be a song whose artist was left out.
	function isWrittenAsSong(entry) {
		return hasArtist(entry) || NUMBERED_RE.test(entry.title);
	}

	// Some comments put a summary (e.g. one line per guest) before the full
	// list and repeat its lines there, so the lines are sorted by time and a
	// line that repeats an earlier one is dropped. Lines are compared before
	// the next line is added, because only the copy in the full list may be
	// followed by its song; the longer title is kept.
	function parseSetlist(text) {
		const entries = new Map();
		const lines = text.split(/\r?\n/);
		let underTalkHeading = false;
		for (const [i, line] of lines.entries()) {
			if (DATE_RE.test(line)) continue;
			const parts = splitSetlistLine(line);
			if (!parts) {
				// Text above the whole list, such as "歌もトークも最高", is no heading.
				if (line.trim())
					underTalkHeading = entries.size > 0 && TALK_HEADING_RE.test(line);
				continue;
			}
			const seconds = parseTimestamp(parts.time);
			// 0:00 marks the waiting screen, not a song or the stream start.
			if (seconds === 0) continue;
			const ownTitle = setlistTitle(parts.rest);
			const title = appendNextLineToShortTitle(ownTitle, lines[i + 1]);
			const key = `${seconds}\t${ownTitle}`;
			if (entries.get(key)?.title.length >= title.length) continue;
			const isTalk = underTalkHeading || TALK_TITLE_RE.test(title);
			entries.set(key, { time: parts.time, seconds, title, isTalk });
		}
		const sorted = [...entries.values()].sort((a, b) => a.seconds - b.seconds);
		const withArtist = sorted.filter(hasArtist);
		if (withArtist.length < sorted.length * MIN_ARTIST_SHARE) return sorted;
		return sorted.map((entry) => ({
			...entry,
			isTalk: entry.isTalk || !isWrittenAsSong(entry),
		}));
	}

	function pickSetlist(commentTexts) {
		let best = [];
		for (const text of commentTexts) {
			const entries = parseSetlist(text);
			if (entries.length > best.length) best = entries;
		}
		return best.length >= MIN_SETLIST_ENTRIES ? best : [];
	}

	function* walk(node) {
		if (node == null || typeof node !== "object") return;
		yield node;
		for (const child of Object.values(node)) yield* walk(child);
	}

	function firstToken(root) {
		for (const node of walk(root)) {
			const token = node.continuationCommand?.token;
			if (token) return token;
		}
		return null;
	}

	function findCommentsToken(json) {
		for (const node of walk(json)) {
			if (node.sectionIdentifier !== "comment-item-section") continue;
			const token = firstToken(node);
			if (token) return token;
		}
		return null;
	}

	function findDescription(json) {
		for (const node of walk(json)) {
			const text =
				node.videoSecondaryInfoRenderer?.attributedDescription?.content;
			if (text) return text;
		}
		return "";
	}

	function commentTexts(json) {
		const texts = [];
		for (const node of walk(json)) {
			const text = node.commentEntityPayload?.properties?.content?.content;
			if (text) texts.push(text);
		}
		return texts;
	}

	// Uses YouTube's internal API because comments are loaded lazily and are
	// not in the DOM until the user scrolls down to them.
	async function innertubeNext(body) {
		const url = "/youtubei/v1/next?prettyPrint=false";
		const context =
			window.ytcfg?.get?.("INNERTUBE_CONTEXT") ?? FALLBACK_INNERTUBE_CONTEXT;
		const res = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ context, ...body }),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
		return res.json();
	}

	// The earliest comment that is only a timestamp, which marks the start.
	function pickStart(commentTexts) {
		let start = null;
		for (const text of commentTexts) {
			const m = text.trim().match(TIMESTAMP_ONLY_RE);
			if (!m) continue;
			const seconds = parseTimestamp(m[1]);
			if (seconds > 0 && (start == null || seconds < start.seconds)) {
				start = { time: m[1], seconds, title: "START" };
			}
		}
		return start;
	}

	// Setlists often list only the songs, so the start time is put in front
	// unless the setlist already begins at or before it.
	function pickTimestamps(commentTexts, description = "") {
		let setlist = pickSetlist(commentTexts);
		if (setlist.length === 0) setlist = pickSetlist([description]);
		const start = pickStart(commentTexts);
		if (!start) return setlist;
		if (setlist.some((e) => e.seconds <= start.seconds)) return setlist;
		return [start, ...setlist];
	}

	// Only top-level continuation items are checked: comment threads hold the
	// token for their replies, and the header holds the sort menu's tokens.
	// The item comes as continuationItemRenderer or continuationItemViewModel.
	function findNextPageToken(json) {
		for (const endpoint of json.onResponseReceivedEndpoints ?? []) {
			for (const action of Object.values(endpoint)) {
				for (const item of action?.continuationItems ?? []) {
					const [kind] = Object.keys(item);
					if (!kind?.startsWith("continuationItem")) continue;
					const token = firstToken(item);
					if (token) return token;
				}
			}
		}
		return null;
	}

	// Yields the list page by page so the buttons can show up as soon as the
	// first page arrives.
	async function* fetchTimestamps(videoId) {
		const watchPage = await innertubeNext({ videoId });
		const texts = [];
		let token = findCommentsToken(watchPage);
		for (let page = 0; token && page < MAX_COMMENT_PAGES; page++) {
			const json = await innertubeNext({ continuation: token });
			texts.push(...commentTexts(json));
			yield pickTimestamps(texts);
			token = findNextPageToken(json);
		}
		// The description waits for the last page, because a later page can
		// still have a setlist and the jump to the start happens only once.
		yield pickTimestamps(texts, findDescription(watchPage));
	}

	function reportProblem(title, err) {
		// Some errors, such as Firefox's fetch failures, carry no stack, so the
		// place that reports the problem is used instead.
		const at =
			err?.stack?.match(SOURCE_LOCATION_RE)?.[1] ??
			new Error().stack?.match(SOURCE_LOCATION_RE)?.[1] ??
			"youtube-time-saver.user.js";
		console.warn({
			type: "about:blank",
			title,
			detail: `${at}: ${err?.message ?? err}`,
		});
	}

	function seekTo(seconds) {
		const player = document.getElementById("movie_player");
		if (typeof player?.seekTo === "function") {
			player.seekTo(seconds, true);
			return;
		}
		const v = document.querySelector("video");
		if (v) v.currentTime = seconds;
	}

	// The entries are sorted by time, so the first match is the earliest.
	function streamStart(entries) {
		return entries.find((entry) => START_TITLE_RE.test(entry.title));
	}

	// Jumps once per load. It stays put when the URL asks for a position
	// (&t=) or the video is already past the start, e.g. when resuming.
	function autoSeekToStart(entries) {
		const start = streamStart(entries);
		if (!start) return false;
		if (new URLSearchParams(location.search).has("t")) return true;
		const video = mainVideo();
		if (!video) return false;
		if (video.currentTime < start.seconds) seekTo(start.seconds);
		return true;
	}

	function nextTimestamp() {
		const video = mainVideo();
		if (!video) return undefined;
		return timestampEntries.find(
			(entry) => entry.seconds >= video.currentTime + NEXT_MIN_GAP_SEC,
		);
	}

	function seekToNextTimestamp() {
		const next = nextTimestamp();
		if (next) seekTo(next.seconds);
	}

	function timestampAfterSong(currentTime) {
		const current = timestampEntries.findLastIndex(
			(entry) => entry.seconds <= currentTime,
		);
		const line = timestampEntries[current];
		if (!line) return undefined;
		if (line.seconds === streamStart(timestampEntries)?.seconds)
			return undefined;
		if (!line.isTalk && currentTime - line.seconds < MIN_SONG_SEC)
			return undefined;
		// Unlike NEXT, this may not skip a line that is about to start, or a
		// song that follows the talk right away would be lost.
		return timestampEntries.slice(current + 1).find((entry) => !entry.isTalk);
	}

	// captureStream leaves the video's own sound alone. A media element source
	// would mute the video while its AudioContext is suspended.
	function captureSound(video) {
		const stream = video.captureStream();
		const [track] = stream.getAudioTracks();
		if (!track) return null;
		soundContext ??= new AudioContext({ sampleRate: SOUND_SAMPLE_RATE });
		const analyser = soundContext.createAnalyser();
		analyser.fftSize = SOUND_BUFFER_SAMPLES;
		const source = soundContext.createMediaStreamSource(stream);
		source.connect(analyser);
		return { src: video.currentSrc, source, track, analyser };
	}

	// Returns null while the sound cannot be heard yet.
	function runningAnalyser(video) {
		// A capture goes silent when the video ends, which ends its track, and
		// when the video loads another source, which leaves the track "live".
		if (
			soundCapture?.track.readyState !== "live" ||
			soundCapture.src !== video.currentSrc
		) {
			soundCapture?.source.disconnect();
			soundCapture = captureSound(video);
			soundPowers = [];
		}
		if (!soundCapture) return null;
		// Browsers keep the context suspended until the user touches the page.
		if (soundContext.state !== "running") {
			soundContext.resume();
			return null;
		}
		return soundCapture.analyser;
	}

	// The mean power of each short frame since the last check.
	function latestSoundPowers(analyser) {
		const samples = new Float32Array(SOUND_BUFFER_SAMPLES);
		analyser.getFloatTimeDomainData(samples);
		const perCheck = (SOUND_SAMPLE_RATE * SOUND_CHECK_INTERVAL_MS) / 1000;
		const powers = [];
		for (
			let start = samples.length - perCheck;
			start < samples.length;
			start += SOUND_FRAME_SAMPLES
		) {
			const frame = samples.subarray(start, start + SOUND_FRAME_SAMPLES);
			powers.push(mean(frame.map((sample) => sample ** 2)));
		}
		return powers;
	}

	function mean(numbers) {
		return numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
	}

	function isTalk(powers) {
		if (powers.length < TALK_WINDOW_FRAMES) return false;
		const quietBelow = mean(powers) * QUIET_POWER_RATIO;
		const quiet = powers.filter((power) => power < quietBelow);
		return quiet.length / powers.length >= TALK_QUIET_SHARE;
	}

	function autoNextOn() {
		if (autoNextChoice != null) return autoNextChoice;
		const title = loadedVideoInfo()?.title ?? getWatchTitle();
		return title.includes(KARAOKE_STREAM_TITLE);
	}

	// Safari has no captureStream, and neither does Firefox before 149.
	function autoNextAvailable() {
		return (
			timestampEntries.length > 0 &&
			"captureStream" in HTMLMediaElement.prototype
		);
	}

	function renderAutoNext() {
		const btn = document.getElementById(AUTO_NEXT_BTN_ID);
		if (!btn) return;
		btn.hidden = !autoNextAvailable();
		btn.classList.toggle("active", autoNextOn());
	}

	// An ad plays in the same video element, with its own sound and position.
	function isPlayingContent(video) {
		return (
			!video.paused &&
			video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
			!video.closest(".ad-showing")
		);
	}

	function skipTalk() {
		// The title can arrive after the list does.
		renderAutoNext();
		const video = mainVideo();
		if (
			!video ||
			!autoNextAvailable() ||
			!autoNextOn() ||
			!isPlayingContent(video)
		) {
			soundPowers = [];
			return;
		}
		const analyser = runningAnalyser(video);
		if (!analyser) return;
		soundPowers = [...soundPowers, ...latestSoundPowers(analyser)].slice(
			-TALK_WINDOW_FRAMES,
		);
		if (!isTalk(soundPowers)) return;
		const next = timestampAfterSong(video.currentTime);
		if (!next) return;
		soundPowers = [];
		seekTo(next.seconds);
	}

	function setTimestamps(entries) {
		timestampEntries = entries;
		renderTimestamps();
	}

	function renderTimestamps() {
		const btn = document.getElementById(TIMESTAMPS_BTN_ID);
		const panel = document.getElementById(TIMESTAMPS_PANEL_ID);
		const nextBtn = document.getElementById(NEXT_BTN_ID);
		if (!btn || !panel || !nextBtn) return;

		// Keep the list open while later pages refine it.
		if (timestampEntries.length === 0) panel.hidden = true;
		panel.replaceChildren(
			...timestampEntries.map((entry) => {
				const row = document.createElement("button");
				// The time is faint so the titles stand out.
				const time = document.createElement("span");
				time.className = TIME_CLASS;
				time.textContent = entry.time;
				row.append(time);
				if (entry.title) row.append(` ${entry.title}`);
				row.onclick = () => {
					seekTo(entry.seconds);
					panel.hidden = true;
				};
				return row;
			}),
		);
		btn.hidden = timestampEntries.length === 0;
		nextBtn.hidden = btn.hidden;
		renderAutoNext();
	}

	async function loadTimestamps() {
		const videoId = location.pathname === "/watch" ? getVideoId() : null;
		if (videoId === timestampsVideoId) return;
		timestampsVideoId = videoId;
		const request = ++timestampsRequest;
		autoNextChoice = null;
		setTimestamps([]);
		if (!videoId) return;

		try {
			let seekDone = false;
			for await (const entries of fetchTimestamps(videoId)) {
				// Stop if another load started, even for the same video after
				// navigating away and back.
				if (request !== timestampsRequest) return;
				setTimestamps(entries);
				if (!seekDone) seekDone = autoSeekToStart(entries);
			}
		} catch (err) {
			if (request !== timestampsRequest) return;
			// Forget the video so the next navigation event tries again.
			timestampsVideoId = null;
			reportProblem("Failed to load timestamps", err);
		}
	}

	// YouTube resets the rate when it loads a video, so changes right after the
	// script sets a rate are undone. Later changes on the main video come from
	// the user, e.g. YouTube's speed menu, even while paused or live.
	function onRateChange(e) {
		const video = e.target;
		if (Math.abs(video.playbackRate - currentRate) <= 0.001) return;
		if (autoPending || Date.now() < enforceUntil) {
			video.playbackRate = currentRate;
			return;
		}
		if (video !== mainVideo()) return;
		manualOverride = true;
		currentRate = video.playbackRate;
		updateButtonStates(currentRate);
	}

	function hookVideo(video) {
		if (hooked.has(video)) return;
		hooked.add(video);
		video.playbackRate = currentRate;
		video.addEventListener("ratechange", onRateChange);
		const onMeta = () => autoSetSpeed();
		video.addEventListener("loadedmetadata", onMeta);
		video.addEventListener("durationchange", onMeta);
		video.addEventListener("seeking", () => {
			soundPowers = [];
		});
	}

	function observePage() {
		const observer = new MutationObserver((mutations) => {
			for (const m of mutations) {
				for (const node of m.addedNodes) {
					if (node.nodeName === "VIDEO") hookVideo(node);
					else if (node.querySelectorAll) {
						for (const v of node.querySelectorAll("video")) hookVideo(v);
					}
				}
			}
			// The masthead can be rendered, or re-rendered, after init.
			createButtons();
		});
		observer.observe(document.documentElement, {
			childList: true,
			subtree: true,
		});
	}

	function init() {
		injectStyle();
		createButtons();
		observePage();

		for (const v of document.querySelectorAll("video")) hookVideo(v);

		autoSetSpeed();

		document.addEventListener(
			"play",
			(e) => {
				if (e.target instanceof HTMLVideoElement) hookVideo(e.target);
				syncVideosFromCurrentRate();
			},
			true,
		);

		document.addEventListener("click", (e) => {
			const panel = document.getElementById(TIMESTAMPS_PANEL_ID);
			if (!panel || panel.hidden) return;
			if (panel.contains(e.target)) return;
			if (document.getElementById(TIMESTAMPS_BTN_ID)?.contains(e.target))
				return;
			panel.hidden = true;
		});

		loadTimestamps();
		setInterval(skipTalk, SOUND_CHECK_INTERVAL_MS);

		window.addEventListener("yt-navigate-finish", () => {
			createButtons();
			autoSetSpeed();
			loadTimestamps();
		});
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init);
	} else {
		init();
	}
})();
