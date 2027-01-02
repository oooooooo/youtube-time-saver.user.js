// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCRIPT = readFileSync(
	join(import.meta.dirname, "youtube-time-saver.user.js"),
	"utf8",
);
const STORAGE_KEY = "youtube-time-saver-default-rate";

function loadScript() {
	new Function(SCRIPT)();
	// Let autoSetSpeed finish its retries and pick the auto rate.
	vi.advanceTimersByTime(5000);
}

function button(label) {
	return [...document.querySelectorAll("button")].find(
		(b) => b.textContent === label,
	);
}

function activeLabel() {
	return document.querySelector("button.active")?.textContent;
}

function rightClick(el) {
	const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
	el.dispatchEvent(e);
	return e;
}

const SETLIST_COMMENT = [
	"00:09:18 START",
	"",
	":_glasslight:セトリ:_glasslight:",
	"00:22:32 都落ち / ヨルシカ",
	"",
	"00:28:54 rain stops, good-bye / におP",
	"",
	"1:00:56 怪獣の花唄 / Vaundy",
].join("\r\n");

// The description of a video whose comments had no timestamps, shortened.
const SETLIST_DESCRIPTION = [
	"よいお年を～",
	"",
	"00:00 OP",
	"02:03 スタート",
	"05:01 ベストバイ1個目",
	"42:56 ベストライブの話",
	"―――",
	"~12/20まで！",
].join("\n");

function nextResponse(description, commentsDisabled) {
	return {
		contents: {
			twoColumnWatchNextResults: {
				results: {
					results: {
						contents: [
							{
								videoSecondaryInfoRenderer: {
									attributedDescription: { content: description },
								},
							},
							{ itemSectionRenderer: { contents: [] } },
							{
								itemSectionRenderer: {
									sectionIdentifier: "comment-item-section",
									contents: commentsDisabled
										? []
										: [continuationItem("COMMENTS_TOKEN")],
								},
							},
						],
					},
				},
			},
		},
	};
}

function continuationItem(token) {
	return {
		continuationItemRenderer: {
			continuationEndpoint: { continuationCommand: { token } },
		},
	};
}

// nextToken is the token for the next page of comments, or null on the last
// page. Each thread also carries a replies token, which must not be followed.
function commentsResponse(texts, nextToken = null) {
	const threads = texts.map(() => ({
		commentThreadRenderer: {
			replies: { contents: [continuationItem("REPLIES_TOKEN")] },
		},
	}));
	return {
		onResponseReceivedEndpoints: [
			{
				reloadContinuationItemsCommand: {
					continuationItems: nextToken
						? [...threads, continuationItem(nextToken)]
						: threads,
				},
			},
		],
		frameworkUpdates: {
			entityBatchUpdate: {
				mutations: texts.map((content) => ({
					payload: {
						commentEntityPayload: { properties: { content: { content } } },
					},
				})),
			},
		},
	};
}

function stubInnertube(commentTexts, options) {
	return stubInnertubePages([commentTexts], options);
}

// pages[i] holds the comment texts of page i + 1. Page n is requested with
// the token "COMMENTS_TOKEN" for n = 1 and "PAGE_<n>" after that.
// held maps a page number to a promise that the response waits for, so a
// test can look at the page before that comment page arrives. Page 0 is the
// first response, which has the description and the comments token.
function stubInnertubePages(
	pages,
	{
		endless = false,
		held = {},
		description = "",
		commentsDisabled = false,
	} = {},
) {
	const fetchMock = vi.fn(async (_url, init) => {
		const body = JSON.parse(init.body);
		let json = nextResponse(description, commentsDisabled);
		if (!body.continuation) await held[0];
		else {
			const page =
				body.continuation === "COMMENTS_TOKEN"
					? 1
					: Number(body.continuation.replace("PAGE_", ""));
			await held[page];
			const hasNext = endless || page < pages.length;
			json = commentsResponse(
				pages[page - 1] ?? [],
				hasNext ? `PAGE_${page + 1}` : null,
			);
		}
		return okResponse(json);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function requestedTokens(fetchMock) {
	return fetchMock.mock.calls
		.map(([, init]) => JSON.parse(init.body).continuation)
		.filter(Boolean);
}

function stubPlayer() {
	const player = document.createElement("div");
	player.id = "movie_player";
	player.seekTo = vi.fn();
	document.body.appendChild(player);
	return player;
}

// A stand-in for YouTube's #movie_player: the player API reports the video it
// has loaded, and the <video> inside it is playing.
function stubWatchPlayer({ videoId, title, duration }) {
	const player = document.getElementById("movie_player") ?? stubPlayer();
	player.videoData = { video_id: videoId, title };
	player.duration = duration;
	player.getVideoData = () => player.videoData;
	player.getDuration = () => player.duration;
	let video = player.querySelector("video");
	if (!video) {
		video = document.createElement("video");
		player.appendChild(video);
	}
	Object.defineProperty(video, "duration", {
		get: () => player.duration,
		configurable: true,
	});
	setPaused(video, false);
	return { player, video };
}

function setPaused(video, paused) {
	Object.defineProperty(video, "paused", {
		value: paused,
		configurable: true,
	});
}

// The title YouTube renders on the watch page. It can still show the previous
// video's title for a moment after navigation.
function renderTitle(title) {
	let el = document.querySelector("#title h1 yt-formatted-string");
	if (!el) {
		const box = document.createElement("div");
		box.id = "title";
		box.innerHTML = "<h1><yt-formatted-string></yt-formatted-string></h1>";
		document.body.appendChild(box);
		el = box.querySelector("yt-formatted-string");
	}
	el.textContent = title;
}

function navigate(url) {
	history.replaceState(null, "", url);
	window.dispatchEvent(new Event("yt-navigate-finish"));
}

function okResponse(json) {
	return { ok: true, status: 200, json: async () => json };
}

function timestampsButton() {
	return button("TIMESTAMPS");
}

function timestampsShown() {
	return vi.waitFor(() => expect(timestampsButton().hidden).toBe(false));
}

function timestampRows() {
	return [
		...document.querySelectorAll("#youtube-time-saver-timestamps-panel button"),
	];
}

function timestampLabels() {
	return timestampRows().map((r) => r.textContent);
}

function timestampsPanel() {
	return document.getElementById("youtube-time-saver-timestamps-panel");
}

function hover(el) {
	el.dispatchEvent(new MouseEvent("mouseenter"));
}

function unhover(el) {
	el.dispatchEvent(new MouseEvent("mouseleave"));
}

function timestampsPanelOpen() {
	const panel = timestampsPanel();
	return panel != null && !panel.hidden;
}

// Each test loads the script again, so listeners from earlier loads must be
// removed or they would react to events in later tests.
let listeners = [];

function trackListeners(target) {
	const original = target.addEventListener;
	target.addEventListener = function (...args) {
		listeners.push([target, args]);
		return original.apply(this, args);
	};
	return () => {
		target.addEventListener = original;
	};
}

let untrack = [];

// Observers from earlier loads must be disconnected for the same reason.
const OriginalMutationObserver = globalThis.MutationObserver;
let observers = [];

class TrackedMutationObserver extends OriginalMutationObserver {
	constructor(callback) {
		super(callback);
		observers.push(this);
	}
}

beforeEach(() => {
	untrack = [trackListeners(window), trackListeners(document)];
	vi.stubGlobal("MutationObserver", TrackedMutationObserver);
	vi.useFakeTimers();
	localStorage.clear();
	history.replaceState(null, "", "/");
	document.head.innerHTML = "";
	document.body.innerHTML = '<div><a id="logo"></a></div>';
});

afterEach(() => {
	for (const observer of observers) observer.disconnect();
	observers = [];
	for (const [target, args] of listeners) target.removeEventListener(...args);
	listeners = [];
	for (const restore of untrack) restore();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("default rate", () => {
	it("uses x3.0 when nothing is stored", () => {
		loadScript();

		expect(activeLabel()).toBe("x3.0");
	});

	it("uses the stored rate for regular videos", () => {
		localStorage.setItem(STORAGE_KEY, "3.5");

		loadScript();

		expect(activeLabel()).toBe("x3.5");
	});

	it("falls back to x3.0 when the stored value is not a button rate", () => {
		localStorage.setItem(STORAGE_KEY, "abc");

		loadScript();

		expect(activeLabel()).toBe("x3.0");
	});

	it("stores the rate of a right-clicked button and applies it", () => {
		loadScript();

		const e = rightClick(button("x2.5"));

		expect(e.defaultPrevented).toBe(true);
		expect(localStorage.getItem(STORAGE_KEY)).toBe("2.5");
		expect(activeLabel()).toBe("x2.5");
	});

	it("does not underline any speed button", () => {
		loadScript();

		for (const label of ["x1.0", "x2.5", "x3.0", "x3.5"]) {
			const { textDecoration } = getComputedStyle(button(label));
			expect(textDecoration, label).not.toContain("underline");
		}
	});

	it("does not change the stored rate on a normal click", () => {
		loadScript();

		button("x2.5").click();

		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
		expect(activeLabel()).toBe("x2.5");
	});
});

describe("playback", () => {
	beforeEach(() => {
		history.replaceState(null, "", "/watch?v=abc");
		stubInnertube([]);
	});

	it("plays a regular video at the default rate", () => {
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});

		loadScript();

		expect(video.playbackRate).toBe(3);
	});

	it("plays a video with a music keyword at 1.0x", () => {
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "【歌枠】Sing",
			duration: 3600,
		});

		loadScript();

		expect(video.playbackRate).toBe(1);
	});

	it.each([
		["【3D LIVE】Merry Go Home【#ホロ0期生ライブ2026】", 1],
		["【3DLIVE】Rise In Motion【轟はじめ】", 1],
		["【2D Live】Song Night", 1],
		["【#FG3Dライブ】MAKE IT, BREAK IT", 1],
		["【雑談】音質バカ悪いけど雑談してみよっか【雪花ラミィ/ホロライブ】", 3],
		["【 3Dコラボ 】最恐ホラゲーに挑戦！！【#hololiveDEV_IS】", 3],
		["🔴 LIVE Solo Queue Predator Ranked Grind", 3],
	])("plays %s at %d.0x", (title, rate) => {
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title,
			duration: 3600,
		});

		loadScript();

		expect(video.playbackRate).toBe(rate);
	});

	it("treats videos of 6 minutes or less as music", () => {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Song",
			duration: 360,
		});
		loadScript();
		expect(video.playbackRate).toBe(1);

		player.videoData = { video_id: "def", title: "Talk" };
		player.duration = 361;
		navigate("/watch?v=def");
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(3);
	});

	it("plays Shorts at the default rate", () => {
		history.replaceState(null, "", "/shorts/xyz");
		document.body.insertAdjacentHTML(
			"beforeend",
			'<div id="shorts-player"><video></video></div>',
		);
		const video = document.querySelector("#shorts-player video");

		loadScript();

		expect(video.playbackRate).toBe(3);
	});

	it("reads the duration from the main player, not from a preview video", () => {
		const preview = document.createElement("video");
		Object.defineProperty(preview, "duration", { value: 15 });
		document.body.prepend(preview);
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});

		loadScript();

		expect(video.playbackRate).toBe(3);
	});

	it("ignores rate changes on a preview video", () => {
		const preview = document.createElement("video");
		document.body.prepend(preview);
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});
		loadScript();

		preview.playbackRate = 1;
		vi.advanceTimersByTime(500);

		expect(activeLabel()).toBe("x3.0");
		expect(video.playbackRate).toBe(3);
	});

	it("puts the rate back when YouTube resets it right after setting", () => {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});
		loadScript();
		player.videoData = { video_id: "def", title: "Talk 2" };
		navigate("/watch?v=def");

		video.playbackRate = 1;
		vi.advanceTimersByTime(500);

		expect(video.playbackRate).toBe(3);
	});

	it("keeps auto speed when YouTube resets the rate while the next video loads", () => {
		renderTitle("Old talk");
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Old talk",
			duration: 1200,
		});
		loadScript();

		// The player still reports the previous video for a moment.
		navigate("/watch?v=def");
		video.playbackRate = 1;
		vi.advanceTimersByTime(500);
		player.videoData = { video_id: "def", title: "New talk" };
		renderTitle("New talk");
		video.dispatchEvent(new Event("loadedmetadata"));
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(3);
		expect(activeLabel()).toBe("x3.0");
	});

	it("waits for the player to report the new video before choosing", () => {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});
		loadScript();

		// The player keeps reporting the previous video, then YouTube resets
		// the rate while loading the new one.
		navigate("/watch?v=def");
		vi.advanceTimersByTime(2500);
		video.playbackRate = 1;
		vi.advanceTimersByTime(500);
		player.videoData = { video_id: "def", title: "Talk 2" };
		video.dispatchEvent(new Event("loadedmetadata"));
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(3);
	});

	it("does not use the previous video's music title after navigation", () => {
		renderTitle("【歌枠】Sing");
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "【歌枠】Sing",
			duration: 3600,
		});
		loadScript();
		expect(video.playbackRate).toBe(1);

		// The page title still shows the music video, but the player has
		// already loaded the next one.
		player.videoData = { video_id: "def", title: "Talk" };
		navigate("/watch?v=def");
		video.dispatchEvent(new Event("loadedmetadata"));
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(3);
	});

	it("keeps a rate the user chose in YouTube's menu while paused", () => {
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});
		loadScript();

		setPaused(video, true);
		video.playbackRate = 2;
		vi.advanceTimersByTime(500);
		setPaused(video, false);
		video.dispatchEvent(new Event("play"));
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(2);
	});

	it("keeps a rate the user chose during a live stream", () => {
		const { video } = stubWatchPlayer({
			videoId: "abc",
			title: "Live",
			duration: Number.POSITIVE_INFINITY,
		});
		loadScript();

		video.playbackRate = 1.5;
		vi.advanceTimersByTime(500);
		video.dispatchEvent(new Event("play"));
		vi.advanceTimersByTime(5000);

		expect(video.playbackRate).toBe(1.5);
	});

	it("keeps a clicked rate until the next video", () => {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 1200,
		});
		loadScript();

		button("x2.5").click();
		video.dispatchEvent(new Event("durationchange"));
		vi.advanceTimersByTime(5000);
		expect(video.playbackRate).toBe(2.5);

		player.videoData = { video_id: "def", title: "Talk 2" };
		navigate("/watch?v=def");
		vi.advanceTimersByTime(5000);
		expect(video.playbackRate).toBe(3);
	});
});

describe("timestamps", () => {
	beforeEach(() => {
		history.replaceState(null, "", "/watch?v=abc");
	});

	it("requests the comments of the current video", async () => {
		const fetchMock = stubInnertube([SETLIST_COMMENT]);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		const [firstUrl, firstInit] = fetchMock.mock.calls[0];
		expect(firstUrl).toContain("/youtubei/v1/next");
		expect(JSON.parse(firstInit.body).videoId).toBe("abc");
		expect(JSON.parse(fetchMock.mock.calls[1][1].body).continuation).toBe(
			"COMMENTS_TOKEN",
		);
	});

	it("shows the TIMESTAMPS button when a setlist comment is found", async () => {
		stubInnertube(["配信お疲れ様でした", SETLIST_COMMENT]);

		loadScript();

		await timestampsShown();
	});

	it("keeps the TIMESTAMPS button hidden when no comment has timestamps", async () => {
		const fetchMock = stubInnertube([
			"配信お疲れ様でした",
			"01:23 ここ好き\n02:34 ここも",
		]);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(true);
	});

	it("does not request comments outside watch pages", () => {
		history.replaceState(null, "", "/");
		const fetchMock = stubInnertube([SETLIST_COMMENT]);

		loadScript();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(timestampsButton().hidden).toBe(true);
	});

	it("lists the timestamped lines of the comment with the most timestamps", async () => {
		stubInnertube(["00:01:00 a\n00:02:00 b\n00:03:00 c", SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampsPanelOpen()).toBe(true);
		expect(timestampLabels()).toEqual([
			"00:09:18 START",
			"00:22:32 都落ち / ヨルシカ",
			"00:28:54 rain stops, good-bye / におP",
			"1:00:56 怪獣の花唄 / Vaundy",
		]);
	});

	it("puts the time in its own element so it can be shown faintly", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		const row = timestampRows()[1];
		expect(row.querySelector(".youtube-time-saver-time").textContent).toBe(
			"00:22:32",
		);
		expect(row.textContent).toBe("00:22:32 都落ち / ヨルシカ");
	});

	it("ignores times next to a date, such as pasted news headlines", async () => {
		const news = [
			"ホロライブ・大空スバル、チャンネル登録者が200万人を突破",
			"エンタメ総合",
			"5/20(水) 18:00",
			"エンタメ総合",
			"5/28(木) 18:00",
			"2026/6/11 18:00",
			"6月17日 18:00",
		].join("\n");
		const talk = [
			"タイムスタンプ🍮",
			"2:30 あじまる屋さん",
			"13:00 鼻ドスの話",
			"20:31 サインの話",
			"25:30 1/2 / 川本真琴",
		].join("\r\n");
		stubInnertube([news, talk]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"2:30 あじまる屋さん",
			"13:00 鼻ドスの話",
			"20:31 サインの話",
			"25:30 1/2 / 川本真琴",
		]);
	});

	it("sorts the lines by time and drops a summary line repeated in the details", async () => {
		stubInnertube([
			[
				"3:33 ◆ 宙科そぴあ ちゃん",
				"12:53 ◆ 水宮枢 ちゃん",
				"",
				"1:16 開始",
				"3:33 ◆ 宙科そぴあ ちゃん",
				"4:31 ・自己紹介",
				"12:53 ◆ 水宮枢 ちゃん",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:16 開始",
			"3:33 ◆ 宙科そぴあ ちゃん",
			"4:31 ・自己紹介",
			"12:53 ◆ 水宮枢 ちゃん",
		]);
	});

	it("reads a tab-separated setlist with the time at the end of each line", async () => {
		stubInnertube([
			[
				"セトリ",
				"1\tHappy Halloween\tJunky\t0:10:21",
				"2\tモニタリング\tDECO*27\t0:17:27",
				"12\t蜜月アン・ドゥ・トロワ\tDATEKEN\t1:35:22",
			].join("\r\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"0:10:21 Happy Halloween / Junky",
			"0:17:27 モニタリング / DECO*27",
			"1:35:22 蜜月アン・ドゥ・トロワ / DATEKEN",
		]);
	});

	it("adds the next line to a title of three characters or less", async () => {
		stubInnertube([
			[
				"セトリです！Japanese and English setlist!!!",
				"0, 1:56",
				"声入り",
				"Start",
				"",
				"1, 3:47",
				"回る空うさぎ / Orangestar",
				"Mawaru Sora Usagi(Spinning Sky Rabbit) / Orangestar",
				"",
				"2, 8:39",
				"帝国少女 / R Sound Design",
			].join("\r\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:56 0, 声入り",
			"3:47 1, 回る空うさぎ / Orangestar",
			"8:39 2, 帝国少女 / R Sound Design",
		]);
	});

	it("uses the next line as the title of a line that has only a time", async () => {
		stubInnertube([
			["1:00", "Song A", "2:00", "Song B", "3:00", "Song C"].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:00 Song A",
			"2:00 Song B",
			"3:00 Song C",
		]);
	});

	it("keeps a title of four characters without the next line", async () => {
		stubInnertube([
			["1:00 abc", "x", "2:00 abcd", "y", "3:00 夜に駆ける", "z"].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:00 abc x",
			"2:00 abcd",
			"3:00 夜に駆ける",
		]);
	});

	it("keeps one line with the next line when a summary repeats a short title", async () => {
		stubInnertube([
			[
				"1:00 A",
				"2:00 Song B",
				"",
				"1:00 A",
				"Artist A",
				"2:00 Song B",
				"3:00 Song C",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:00 A Artist A",
			"2:00 Song B",
			"3:00 Song C",
		]);
	});

	it("adds the next line to a short title in a tab-separated line", async () => {
		stubInnertube([
			[
				"1\tab\t0:10:21",
				"Song A",
				"2\tSong B\t0:17:27",
				"3\tSong C\t0:20:00",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"0:10:21 ab Song A",
			"0:17:27 Song B",
			"0:20:00 Song C",
		]);
	});

	it("does not add a next line that is empty or has its own time", async () => {
		stubInnertube([
			[
				"1:00 a",
				"b 2:00",
				"3:00 c",
				"5/20(水) 18:00",
				"4:00 d",
				"  ",
				"after",
				"5:00 e",
				"",
				"after",
				"6:00 f",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"1:00 a",
			"2:00 b",
			"3:00 c",
			"4:00 d",
			"5:00 e",
			"6:00 f",
		]);
	});

	it("leaves 0:00 lines out of the setlist", async () => {
		stubInnertube([
			[
				"0:00 待機画面",
				"00:00:00 開始前",
				"0:05:00 開始",
				"0:10:00 Song A / Artist",
				"0:20:00 Song B / Artist",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"0:05:00 開始",
			"0:10:00 Song A / Artist",
			"0:20:00 Song B / Artist",
		]);
	});

	it("does not count 0:00 lines as setlist lines", async () => {
		const fetchMock = stubInnertube([
			[
				"0:00 待機画面",
				"0:00 また待機",
				"0:10:00 Song A",
				"0:20:00 Song B",
			].join("\n"),
		]);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(true);
	});

	it("has no START button", async () => {
		stubInnertube([SETLIST_COMMENT, "5:00"]);
		loadScript();
		await timestampsShown();

		expect(button("START")).toBeUndefined();
	});

	it("lists a timestamp-only comment as START when no setlist exists", async () => {
		stubInnertube(["配信お疲れ様でした", " 0:17 \n", "0:00"]);
		const player = stubPlayer();
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()).toEqual(["0:17 START"]);
		timestampRows()[0].click();
		expect(player.seekTo).toHaveBeenCalledWith(17, true);
	});

	it("puts the start time before a setlist that has no start", async () => {
		stubInnertube([
			[
				"0:10:21 Song A / Artist",
				"0:17:27 Song B / Artist",
				"0:24:32 Song C",
			].join("\n"),
			"9:00",
			"5:00",
		]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"5:00 START",
			"0:10:21 Song A / Artist",
			"0:17:27 Song B / Artist",
			"0:24:32 Song C",
		]);
	});

	it("does not add START when the setlist already starts earlier", async () => {
		stubInnertube([SETLIST_COMMENT, "10:00"]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()[0]).toBe("00:09:18 START");
		expect(timestampLabels()).toHaveLength(4);
	});

	it("does not use a single timestamp with other text as the start", async () => {
		const fetchMock = stubInnertube(["0:17 ここ好き", "0:00"]);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(true);
	});

	it("lists the timestamps of the description when no comment has any", async () => {
		stubInnertubePages([["配信お疲れ様でした"], ["楽しかった"]], {
			description: SETLIST_DESCRIPTION,
		});

		loadScript();

		await timestampsShown();
		expect(timestampLabels()).toEqual([
			"02:03 スタート",
			"05:01 ベストバイ1個目",
			"42:56 ベストライブの話",
		]);
	});

	it("lists the timestamps of the description when comments are disabled", async () => {
		stubInnertubePages([], {
			description: SETLIST_DESCRIPTION,
			commentsDisabled: true,
		});

		loadScript();

		await timestampsShown();
		expect(timestampRows()).toHaveLength(3);
	});

	it("prefers a setlist on a later page of comments to the description", async () => {
		const { promise: page2, resolve: releasePage2 } = Promise.withResolvers();
		const fetchMock = stubInnertubePages(
			[["楽しかった"], ["0:01:00 a\n0:02:00 b\n0:03:00 c"]],
			{ description: SETLIST_DESCRIPTION, held: { 2: page2 } },
		);
		loadScript();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		expect(timestampsButton().hidden).toBe(true);

		releasePage2();

		await timestampsShown();
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampLabels()).toEqual(["0:01:00 a", "0:02:00 b", "0:03:00 c"]);
	});

	it("puts the start time from a comment before the description's timestamps", async () => {
		stubInnertube(["0:17"], { description: SETLIST_DESCRIPTION });

		loadScript();

		await vi.waitFor(() => expect(timestampRows()).toHaveLength(4));
		expect(timestampLabels()[0]).toBe("0:17 START");
	});

	it("does not show the description's timestamps after leaving the video", async () => {
		const { promise: watchPage, resolve: releaseWatchPage } =
			Promise.withResolvers();
		const fetchMock = stubInnertubePages([], {
			description: SETLIST_DESCRIPTION,
			commentsDisabled: true,
			held: { 0: watchPage },
		});
		loadScript();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

		navigate("/");
		releaseWatchPage();

		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(true);
	});

	it("finds a setlist on a later page of comments", async () => {
		const fetchMock = stubInnertubePages([
			["配信お疲れ様でした"],
			["楽しかった"],
			[SETLIST_COMMENT],
		]);

		loadScript();

		await timestampsShown();
		expect(requestedTokens(fetchMock)).toEqual([
			"COMMENTS_TOKEN",
			"PAGE_2",
			"PAGE_3",
		]);
	});

	it("shows the buttons from the first page before later pages arrive", async () => {
		stubInnertubePages([[SETLIST_COMMENT], ["楽しかった"]], {
			held: { 2: new Promise(() => {}) },
		});

		loadScript();

		await timestampsShown();
	});

	it("updates the open list when a later page has a longer setlist", async () => {
		const { promise: page2, resolve: releasePage2 } = Promise.withResolvers();
		stubInnertubePages(
			[["0:01:00 a\n0:02:00 b\n0:03:00 c"], [SETLIST_COMMENT]],
			{ held: { 2: page2 } },
		);
		loadScript();
		await timestampsShown();
		timestampsButton().click();
		expect(timestampRows()).toHaveLength(3);

		releasePage2();

		await vi.waitFor(() => expect(timestampRows()).toHaveLength(4));
		expect(timestampsPanelOpen()).toBe(true);
	});

	it("stops after five pages of comments", async () => {
		const fetchMock = stubInnertubePages([], { endless: true });

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6));
		await vi.advanceTimersByTimeAsync(100);
		expect(requestedTokens(fetchMock)).toEqual([
			"COMMENTS_TOKEN",
			"PAGE_2",
			"PAGE_3",
			"PAGE_4",
			"PAGE_5",
		]);
	});

	it("seeks to the clicked time and closes the list", async () => {
		stubInnertube([SETLIST_COMMENT]);
		const player = stubPlayer();
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		timestampRows()[1].click();

		expect(player.seekTo).toHaveBeenCalledWith(22 * 60 + 32, true);
		expect(timestampsPanelOpen()).toBe(false);
	});

	it("closes the list on a click outside it", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();

		timestampsButton().click();
		document.body.click();
		expect(timestampsPanelOpen()).toBe(false);
	});

	it("keeps the list open on a click on the TIMESTAMPS button", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();

		// A tap on a touch screen opens the list without a hover.
		timestampsButton().click();
		timestampsButton().click();

		expect(timestampsPanelOpen()).toBe(true);
	});

	it("opens the list when the pointer is over the TIMESTAMPS button", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();

		hover(timestampsButton());

		expect(timestampsPanelOpen()).toBe(true);
	});

	it("closes the list shortly after the pointer leaves the TIMESTAMPS button", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();
		hover(timestampsButton());

		unhover(timestampsButton());
		expect(timestampsPanelOpen()).toBe(true);
		vi.advanceTimersByTime(300);

		expect(timestampsPanelOpen()).toBe(false);
	});

	it("keeps the list open while the pointer moves from the button to the list", async () => {
		stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await timestampsShown();
		hover(timestampsButton());

		unhover(timestampsButton());
		hover(timestampsPanel());
		vi.advanceTimersByTime(1000);
		expect(timestampsPanelOpen()).toBe(true);

		unhover(timestampsPanel());
		vi.advanceTimersByTime(300);
		expect(timestampsPanelOpen()).toBe(false);
	});

	it("shows a setlist that arrived before the buttons were created", async () => {
		document.body.innerHTML = "";
		const fetchMock = stubInnertube([SETLIST_COMMENT]);
		loadScript();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);

		document.body.innerHTML = '<div><a id="logo"></a></div>';
		window.dispatchEvent(new Event("yt-navigate-finish"));

		expect(timestampsButton().hidden).toBe(false);
	});

	it("uses the time column, not a time-like song title, in a tab-separated line", async () => {
		stubInnertube([
			[
				"1\t4:33\tJohn Cage\t0:10:21",
				"2\tSong B\tArtist\t0:17:27",
				"3\tSong C\tArtist\t0:24:32",
			].join("\n"),
		]);
		loadScript();
		await timestampsShown();
		timestampsButton().click();

		expect(timestampLabels()).toEqual([
			"0:10:21 4:33 / John Cage",
			"0:17:27 Song B / Artist",
			"0:24:32 Song C / Artist",
		]);
	});

	it("does not treat out-of-range minutes or seconds as timestamps", async () => {
		const fetchMock = stubInnertube(["1:75 a\n1:99 b\n1:61:00 c"]);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(true);
	});

	it("follows a view-model continuation to the next page", async () => {
		const fetchMock = vi.fn(async (_url, init) => {
			const body = JSON.parse(init.body);
			if (!body.continuation) return okResponse(nextResponse());
			if (body.continuation === "PAGE_2") {
				return okResponse(commentsResponse([SETLIST_COMMENT]));
			}
			const page1 = commentsResponse(["楽しかった"]);
			page1.onResponseReceivedEndpoints[0].reloadContinuationItemsCommand.continuationItems.push(
				{
					continuationItemViewModel: {
						continuationCommand: {
							innertubeCommand: { continuationCommand: { token: "PAGE_2" } },
						},
					},
				},
			);
			return okResponse(page1);
		});
		vi.stubGlobal("fetch", fetchMock);

		loadScript();

		await timestampsShown();
		expect(requestedTokens(fetchMock)).toEqual(["COMMENTS_TOKEN", "PAGE_2"]);
	});

	it("ignores an older request for the same video after navigating back", async () => {
		const { promise: firstHeld, resolve: releaseFirst } =
			Promise.withResolvers();
		let commentRequests = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url, init) => {
				const body = JSON.parse(init.body);
				if (!body.continuation) return okResponse(nextResponse());
				commentRequests++;
				if (commentRequests === 1) {
					await firstHeld;
					return okResponse(
						commentsResponse(["0:01:00 old\n0:02:00 old\n0:03:00 old"]),
					);
				}
				return okResponse(commentsResponse([SETLIST_COMMENT]));
			}),
		);
		loadScript();
		navigate("/watch?v=def");
		navigate("/watch?v=abc");
		await timestampsShown();

		releaseFirst();
		await vi.advanceTimersByTimeAsync(100);
		timestampsButton().click();

		expect(timestampLabels()[0]).toBe("00:09:18 START");
	});

	it("tries again on the next navigation after a failed request", async () => {
		let fail = true;
		const fetchMock = vi.fn(async (_url, init) => {
			if (fail) return { ok: false, status: 503, json: async () => ({}) };
			const body = JSON.parse(init.body);
			return okResponse(
				body.continuation
					? commentsResponse([SETLIST_COMMENT])
					: nextResponse(),
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		vi.spyOn(console, "warn").mockImplementation(() => {});
		loadScript();
		await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());

		fail = false;
		window.dispatchEvent(new Event("yt-navigate-finish"));

		await timestampsShown();
	});

	it("creates the buttons when the logo appears later", async () => {
		document.body.innerHTML = "";
		stubInnertube([]);
		loadScript();
		expect(button("x3.0")).toBeUndefined();

		document.body.innerHTML = '<div><a id="logo"></a></div>';
		await vi.advanceTimersByTimeAsync(0);

		expect(button("x3.0")).toBeDefined();
	});

	it("puts a source line in the problem detail even without a stack", async () => {
		const err = new Error("Network offline");
		err.stack = undefined;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw err;
			}),
		);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		loadScript();

		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		expect(warn.mock.calls[0][0].detail).toMatch(/^\S+:\d+: Network offline$/);
	});

	it("reports a failed request as an RFC 9457 problem", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })),
		);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		loadScript();

		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		const problem = warn.mock.calls[0][0];
		expect(problem.type).toBe("about:blank");
		expect(problem.title).toBe("Failed to load timestamps");
		expect(problem.detail).toContain("503");
		expect(timestampsButton().hidden).toBe(true);
	});
});

describe("auto seek to the start", () => {
	beforeEach(() => {
		history.replaceState(null, "", "/watch?v=abc");
	});

	function stubPlayingVideo(currentTime = 0) {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 7200,
		});
		Object.defineProperty(video, "currentTime", {
			value: currentTime,
			configurable: true,
		});
		return player;
	}

	it("jumps to a START line in the setlist", async () => {
		stubInnertube([SETLIST_COMMENT]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(9 * 60 + 18, true),
		);
	});

	it("jumps to a line that says the stream started", async () => {
		stubInnertube([
			["00:01:05 配信開始", "00:03:42 大会開始", "00:11:31 でんせつ"].join(
				"\n",
			),
		]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(65, true),
		);
		expect(player.seekTo).toHaveBeenCalledTimes(1);
	});

	it("jumps to a time whose next line says the stream started", async () => {
		stubInnertube([
			["1:56", "開始", "3:47", "Song A", "8:39", "Song B"].join("\n"),
		]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(116, true),
		);
	});

	it("jumps to a time whose next line says the voice comes in", async () => {
		stubInnertube([
			[
				"0, 1:56",
				"声入り",
				"",
				"1, 3:47",
				"回る空うさぎ / Orangestar",
				"",
				"2, 8:39",
				"帝国少女 / R Sound Design",
			].join("\r\n"),
		]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(116, true),
		);
	});

	it("jumps to a line of the description that says the stream started", async () => {
		stubInnertube(["楽しかった"], { description: SETLIST_DESCRIPTION });
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(2 * 60 + 3, true),
		);
		expect(player.seekTo).toHaveBeenCalledTimes(1);
	});

	it("jumps to a comment that is only a timestamp", async () => {
		stubInnertube(["0:17"]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() =>
			expect(player.seekTo).toHaveBeenCalledWith(17, true),
		);
	});

	it("does not jump to the first song of a setlist without a start", async () => {
		const fetchMock = stubInnertube([
			[
				"1\tSong A\tArtist\t0:10:21",
				"2\tSong B\tArtist\t0:17:27",
				"3\tSong C\tArtist\t0:24:32",
			].join("\n"),
		]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(timestampsButton().hidden).toBe(false);
		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("does not jump when the URL has a start position", async () => {
		history.replaceState(null, "", "/watch?v=abc&t=100");
		const fetchMock = stubInnertube([SETLIST_COMMENT]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("does not jump back when the video is already past the start", async () => {
		const fetchMock = stubInnertube([SETLIST_COMMENT]);
		const player = stubPlayingVideo(1200);

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(100);
		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("jumps only once even if a later page has an earlier start", async () => {
		const fetchMock = stubInnertubePages([[SETLIST_COMMENT], ["5:00"]]);
		const player = stubPlayingVideo();

		loadScript();

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		await vi.advanceTimersByTimeAsync(100);
		expect(player.seekTo).toHaveBeenCalledTimes(1);
		expect(player.seekTo).toHaveBeenCalledWith(9 * 60 + 18, true);
	});
});

describe("next timestamp", () => {
	beforeEach(() => {
		history.replaceState(null, "", "/watch?v=abc&t=1");
	});

	function stubVideoAt(currentTime) {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title: "Talk",
			duration: 7200,
		});
		Object.defineProperty(video, "currentTime", {
			value: currentTime,
			configurable: true,
			writable: true,
		});
		return { player, video };
	}

	const LIST = ["0:45 Song A", "2:02 Song B", "3:30 Song C"].join("\n");

	it("shows the NEXT button with the TIMESTAMPS button", async () => {
		stubInnertube([LIST]);
		stubVideoAt(0);

		loadScript();

		expect(button("NEXT").hidden).toBe(true);
		await timestampsShown();
		expect(button("NEXT").hidden).toBe(false);
	});

	it("jumps to the first line after the current position", async () => {
		stubInnertube([LIST]);
		const { player } = stubVideoAt(70);

		loadScript();
		await vi.waitFor(() => expect(button("NEXT").hidden).toBe(false));
		button("NEXT").click();

		expect(player.seekTo).toHaveBeenCalledWith(122, true);
	});

	it("skips the line the video has just jumped to", async () => {
		stubInnertube([LIST]);
		const { player } = stubVideoAt(122.3);

		loadScript();
		await vi.waitFor(() => expect(button("NEXT").hidden).toBe(false));
		button("NEXT").click();

		expect(player.seekTo).toHaveBeenCalledWith(210, true);
	});

	it("shows the next line as a tooltip", async () => {
		stubInnertube([LIST]);
		const { video } = stubVideoAt(70);

		loadScript();
		await vi.waitFor(() => expect(button("NEXT").hidden).toBe(false));
		hover(button("NEXT"));
		expect(button("NEXT").title).toBe("2:02 Song B");

		video.currentTime = 150;
		hover(button("NEXT"));
		expect(button("NEXT").title).toBe("3:30 Song C");

		video.currentTime = 300;
		hover(button("NEXT"));
		expect(button("NEXT").title).toBe("");
	});

	it("does nothing after the last line", async () => {
		stubInnertube([LIST]);
		const { player } = stubVideoAt(300);

		loadScript();
		await vi.waitFor(() => expect(button("NEXT").hidden).toBe(false));
		button("NEXT").click();

		expect(player.seekTo).not.toHaveBeenCalled();
	});
});

describe("auto next", () => {
	const LIST = ["1:40 Song A", "10:00 Song B", "20:00 Song C"].join("\n");
	const KARAOKE_TITLE = "【歌枠】Singing tonight";

	beforeEach(() => {
		history.replaceState(null, "", "/watch?v=abc&t=1");
	});

	afterEach(() => {
		delete HTMLMediaElement.prototype.captureStream;
	});

	// A stand-in for the browser's audio capture. A song sounds all the time;
	// talk has a gap after every word. Like a real context, one that is
	// suspended starts only after the user has touched the page. When the video
	// loads another source, an earlier capture goes silent but its track stays
	// "live"; when the video ends, the track ends, as measured in Chrome 156.
	function stubSound() {
		const sound = {
			now: "song",
			contextState: "running",
			touched: false,
			hasTrack: true,
		};
		HTMLMediaElement.prototype.captureStream = function () {
			const source = this.currentSrc;
			const track = {
				readyState: "live",
				silent: () =>
					track.readyState === "ended" || this.currentSrc !== source,
			};
			this.addEventListener("ended", () => {
				track.readyState = "ended";
			});
			return { getAudioTracks: () => (sound.hasTrack ? [track] : []) };
		};
		class FakeAudioContext {
			constructor({ sampleRate }) {
				this.sampleRate = sampleRate;
			}
			get state() {
				return sound.contextState;
			}
			async resume() {
				if (sound.touched) sound.contextState = "running";
			}
			createAnalyser() {
				const wordLength = this.sampleRate * 0.2;
				return {
					getFloatTimeDomainData(samples) {
						const cutOff = !this.track || this.track.silent();
						for (let i = 0; i < samples.length; i++) {
							const inGap = Math.floor(i / wordLength) % 2 === 1;
							const silent = cutOff || (sound.now === "talk" && inGap);
							samples[i] = silent ? 0 : 0.5;
						}
					},
				};
			}
			createMediaStreamSource(stream) {
				if (stream.getAudioTracks().length === 0)
					throw new DOMException("No audio track", "InvalidStateError");
				return {
					disconnect() {},
					connect(analyser) {
						analyser.track = stream.getAudioTracks()[0];
					},
				};
			}
		}
		vi.stubGlobal("AudioContext", FakeAudioContext);
		return sound;
	}

	function stubStreamAt(currentTime, title = KARAOKE_TITLE) {
		const { player, video } = stubWatchPlayer({
			videoId: "abc",
			title,
			duration: 7200,
		});
		const state = { currentTime, readyState: 4, currentSrc: "blob:first" };
		for (const [name, value] of Object.entries(state))
			Object.defineProperty(video, name, {
				value,
				configurable: true,
				writable: true,
			});
		player.seekTo.mockImplementation((seconds) => {
			video.currentTime = seconds;
			video.dispatchEvent(new Event("seeking"));
		});
		return { player, video };
	}

	async function start(comment = LIST) {
		stubInnertube([comment]);
		loadScript();
		await timestampsShown();
	}

	function play(seconds) {
		return vi.advanceTimersByTimeAsync(seconds * 1000);
	}

	function autoIsOn() {
		return button("AUTO").classList.contains("active");
	}

	it("jumps to the next song when a song ends and talk begins", async () => {
		const sound = stubSound();
		const { player } = stubStreamAt(300);
		await start();

		await play(60);
		expect(player.seekTo).not.toHaveBeenCalled();
		sound.now = "talk";
		await play(20);

		expect(player.seekTo).toHaveBeenCalledTimes(1);
		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it.each([
		[KARAOKE_TITLE, true],
		["Talk", false],
	])("starts with AUTO on only for a karaoke stream: %s", async (title, on) => {
		const sound = stubSound();
		const { player } = stubStreamAt(300, title);
		await start();
		sound.now = "talk";
		await play(20);

		expect(button("AUTO").hidden).toBe(false);
		expect(autoIsOn()).toBe(on);
		expect(player.seekTo).toHaveBeenCalledTimes(on ? 1 : 0);
	});

	it("turns AUTO off and on with a click", async () => {
		const sound = stubSound();
		const { player } = stubStreamAt(300);
		await start();

		button("AUTO").click();
		expect(autoIsOn()).toBe(false);
		sound.now = "talk";
		await play(20);
		expect(player.seekTo).not.toHaveBeenCalled();

		button("AUTO").click();
		expect(autoIsOn()).toBe(true);
		await play(20);
		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it("follows the title again on the next video", async () => {
		stubSound();
		stubStreamAt(300);
		await start();
		button("AUTO").click();
		expect(autoIsOn()).toBe(false);

		stubWatchPlayer({ videoId: "def", title: KARAOKE_TITLE, duration: 7200 });
		navigate("/watch?v=def&t=1");
		await play(1);

		expect(autoIsOn()).toBe(true);
	});

	it("keeps AUTO lit when a speed button is clicked", async () => {
		stubSound();
		stubStreamAt(300);
		await start();

		button("x2.5").click();

		expect(autoIsOn()).toBe(true);
	});

	it("lets the talk in the first 30 seconds after a line play", async () => {
		const sound = stubSound();
		sound.now = "talk";
		const { player, video } = stubStreamAt(129);
		await start();

		await play(20);
		expect(player.seekTo).not.toHaveBeenCalled();

		video.currentTime = 131;
		await play(2);
		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it.each([["0:10 START"], ["0:10 START\n0:10 声入り"]])(
		"does not skip the talk between the stream start and the first song: %j",
		async (startLines) => {
			const sound = stubSound();
			sound.now = "talk";
			const { player } = stubStreamAt(90);
			await start(`${startLines}\n${LIST}`);

			await play(20);

			expect(player.seekTo).not.toHaveBeenCalled();
		},
	);

	it.each([
		["paused", (video) => setPaused(video, true)],
		["buffering", (video) => (video.readyState = 2)],
		[
			"showing an ad",
			(video) => video.parentElement.classList.add("ad-showing"),
		],
	])("does not jump while the video is %s", async (_name, interrupt) => {
		const sound = stubSound();
		const { player, video } = stubStreamAt(300);
		await start();
		interrupt(video);
		sound.now = "talk";

		await play(30);

		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("listens afresh after the user moves to another position", async () => {
		const sound = stubSound();
		const { player, video } = stubStreamAt(120);
		await start();
		sound.now = "talk";
		await play(20);

		video.currentTime = 800;
		video.dispatchEvent(new Event("seeking"));
		sound.now = "song";
		await play(30);

		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("starts listening once the browser allows sound after a click", async () => {
		const sound = stubSound();
		sound.contextState = "suspended";
		const { player } = stubStreamAt(300);
		await start();
		sound.now = "talk";
		await play(20);
		expect(player.seekTo).not.toHaveBeenCalled();

		sound.touched = true;
		await play(20);

		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it("keeps listening after the video loads another source", async () => {
		const sound = stubSound();
		const { player, video } = stubStreamAt(300);
		await start();
		await play(5);

		video.currentSrc = "blob:second";
		await play(20);
		expect(player.seekTo).not.toHaveBeenCalled();
		sound.now = "talk";
		await play(20);

		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it("hides AUTO in a browser that cannot capture the sound", async () => {
		stubStreamAt(300);

		await start();
		await play(20);

		expect(button("NEXT").hidden).toBe(false);
		expect(button("AUTO").hidden).toBe(true);
	});

	it("keeps listening when the video is played again after its end", async () => {
		const sound = stubSound();
		const { player, video } = stubStreamAt(300);
		await start();
		await play(5);

		video.dispatchEvent(new Event("ended"));
		await play(20);
		expect(player.seekTo).not.toHaveBeenCalled();
		sound.now = "talk";
		await play(20);

		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it("waits for a video whose sound has not arrived yet", async () => {
		const sound = stubSound();
		sound.hasTrack = false;
		const { player } = stubStreamAt(300);
		await start();
		await play(5);

		sound.hasTrack = true;
		sound.now = "talk";
		await play(20);

		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it.each([
		"選曲理由",
		"トーク②",
		"雑談パート",
		"└曲終了",
		"歌い終えて",
		"告知",
		"宣伝タイム",
	])("skips talk soon after a line that says it is talk: %s", async (title) => {
		const sound = stubSound();
		sound.now = "talk";
		const { player } = stubStreamAt(301);
		await start(`${LIST}\n5:00 ${title}`);

		await play(20);

		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it("jumps over a talk line to the next song", async () => {
		const sound = stubSound();
		sound.now = "talk";
		const { player } = stubStreamAt(290);
		await start(`${LIST}\n5:00 選曲理由\n7:00 雑談`);

		await play(20);

		expect(player.seekTo).toHaveBeenCalledTimes(1);
		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	// Shortened from a real comment.
	const SONGS_THEN_TALK = [
		"SET LIST",
		"00:05:03 M01. ユキトキ / やなぎなぎ",
		"00:11:30 M02. 世界は恋に落ちている / CHiCO with HoneyWorks",
		"00:19:04 M03. ブルーバード / いきものがかり",
		"",
		"✨曲間トークとか✨",
		"00:09:31 01. 今日の背景にもピッタリの1曲（ユキトキ）",
		"00:16:42 02. 🛼「バカは助かるじゃないですか」",
	].join("\n");

	it("does not take the lines under a talk heading for songs", async () => {
		const sound = stubSound();
		sound.now = "talk";
		const { player } = stubStreamAt(9 * 60 + 33);
		await start(SONGS_THEN_TALK);

		await play(20);

		expect(player.seekTo).toHaveBeenCalledTimes(1);
		expect(player.seekTo).toHaveBeenCalledWith(11 * 60 + 30, true);
	});

	it("does not take praise for the talk above a setlist for a heading", async () => {
		const sound = stubSound();
		sound.now = "talk";
		const { player } = stubStreamAt(110);
		await start(`歌もトークも最高！\n${LIST}`);

		await play(20);

		expect(player.seekTo).not.toHaveBeenCalled();
	});

	it("takes lines without an artist for talk when songs are listed with one", async () => {
		const sound = stubSound();
		sound.now = "talk";
		const { player } = stubStreamAt(301);
		await start(
			[
				"1:40 Song A / Artist",
				"5:00 家はちいかわとポケモンで埋まってる",
				"7:00 くしゃみ",
				"10:00 Song B / Artist",
				"20:00 Song C / Artist",
			].join("\n"),
		);

		await play(20);

		expect(player.seekTo).toHaveBeenCalledTimes(1);
		expect(player.seekTo).toHaveBeenCalledWith(600, true);
	});

	it.each(["M08. ポピー the クラウン", "06. ignited", "6, 不可思議のカルテ"])(
		"takes a numbered line without an artist for a song: %s",
		async (title) => {
			const sound = stubSound();
			sound.now = "talk";
			const { player } = stubStreamAt(290);
			await start(
				[
					"1:40 M01. Song A / Artist",
					`10:00 ${title}`,
					"20:00 M09. Song C / Artist",
				].join("\n"),
			);

			await play(20);

			expect(player.seekTo).toHaveBeenCalledWith(600, true);
		},
	);
});
