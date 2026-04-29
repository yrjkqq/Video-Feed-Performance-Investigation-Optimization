# Video Feed Performance Investigation & Optimization

## Investigation

### Symptoms → Causes Mapping

| User Symptom | Root Cause |
|---|---|
| "Laggy after scrolling a while" | No `windowSize` limit — all 120 items stay mounted in memory |
| "Choppy after longer use" | `useEffect` with no dependency array runs on every render; inline style objects recreated each render |
| "Pause when tapping Like/Follow" | `toggleLike`/`toggleFollow` called `videos.map()` over all 120 items, causing full list re-render |
| "Black screen on Android during transitions" | No `viewabilityConfig` ref stability — handler was recreated each render, causing FlatList re-registration |
| "Everything reloads on return" | No `removeClippedSubviews`; no separation between feed data and interaction state |
| "Thumbnails slow on weak networks" | WebView page had no `preconnect` or `dns-prefetch` hints |

---

## Prioritization

### P0 — Caused direct user-visible lag

**1. Interaction state mixed into feed data array**

Original code stored `liked` and `followed` inside each item in the `videos` array. Every `toggleLike` call did:

```js
setVideos(videos.map(item => item.id === id ? { ...item, liked: !item.liked } : item))
```

This creates 120 new objects and invalidates the entire FlatList's render cache on a single tap. Fixed by separating interaction state into a `Map<id, InteractionState>`, updated with O(1) writes that do not touch the feed array at all.

**2. `onViewableItemsChanged` not wrapped in `useCallback` + missing `viewabilityConfig` ref**

FlatList requires a stable function reference for `onViewableItemsChanged`. Without `useCallback`, a new function is created on every parent render, causing FlatList to tear down and re-register its internal viewability observer — a likely cause of the Android black screen symptom.

Fixed with `useCallback(fn, [])` and a `useRef` for `viewabilityConfig`.

**3. No `windowSize` / `maxToRenderPerBatch` / `removeClippedSubviews`**

FlatList defaults render far too much off-screen content for a full-screen video feed. With 120 items:

- Default `windowSize={21}` keeps ~10 screens of content mounted simultaneously
- Set to `windowSize={3}` (current + 1 above + 1 below)
- `maxToRenderPerBatch={2}` prevents frame drops during fast scroll
- `removeClippedSubviews` unmounts off-screen views at the native layer

### P1 — Caused degraded experience

**4. `VideoCard` not memoised**

Without `React.memo`, every parent state change re-rendered all visible cards. Wrapped in `React.memo` with stable callback props so only the card whose interaction changed re-renders.

**5. `useEffect` with no dependency array**

```js
useEffect(() => { console.log('Feed rendered'); }); // runs on every render
```

Harmless in this stub, but the pattern would cause real damage if the effect did I/O. Added `[]` dependency and removed the log.

**6. `visibleVideoIds` stored as Array, lookups via `includes` (O(n))**

Replaced with `Set<string>` — `set.has(id)` is O(1). Matters for the render path of every card on every scroll event.

**7. Inline style objects**

`style={{ padding: 16, ... }}` creates a new object on every render. Moved all styles to `StyleSheet.create()` which is evaluated once and passed as an integer reference internally.

### P2 — Maintainability

- `keyExtractor` was `${item.id}-${index}` — the index suffix is redundant and causes key instability on list mutations. Changed to `item.id`.
- Modal had no `onRequestClose` (Android back button was unhandled) and no `accessibilityViewIsModal`.
- Touch targets had no `hitSlop` — interactive elements were below the recommended 44×44pt minimum.

---

## Changes

### Architecture: Separate feed data from interaction state

```
Before:
  videos: VideoItem[]   ← liked, followed live here
  toggleLike → map(120 items) → setVideos → full list re-render

After:
  mockVideos: VideoItem[]            ← immutable, never changes
  interactions: Map<id, State>       ← only this updates on tap
  toggleLike → Map.set(id) → only affected VideoCard re-renders
```

### Component breakdown

```
VideoFeedScreen
├── FlatList (stable callbacks, tuned windowSize)
│   └── VideoCard (React.memo — only re-renders when its own interaction changes)
└── CommentsModal (React.memo — isolated from feed state)
```

### WebView / Hybrid Resource Optimization

Original:

```html
<head>
  <title>Video Detail</title>
</head>
```

Improved:

```html
<head>
  <title>Video Detail</title>
  <!-- Resolve DNS for media hosts before the browser needs them -->
  <link rel="dns-prefetch" href="//cdn.example.com" />
  <link rel="dns-prefetch" href="//media.example.com" />
  <!-- Establish TCP+TLS connections early for critical resources -->
  <link rel="preconnect" href="https://cdn.example.com" crossorigin />
  <link rel="preconnect" href="https://media.example.com" crossorigin />
  <!-- Preload the above-fold cover image — it's LCP candidate -->
  <link rel="preload" as="image" href="https://cdn.example.com/covers/video-1.jpg" />
</head>
<body>
  <img src="https://cdn.example.com/covers/video-1.jpg" />
  <!-- loading="lazy" defers video fetch until user interaction -->
  <video src="https://media.example.com/videos/video-1.mp4"
         preload="none"
         poster="https://cdn.example.com/covers/video-1.jpg">
  </video>
</body>
```

Why:
- `dns-prefetch` eliminates DNS resolution time (~20–120ms per host) before the resource is requested
- `preconnect` eliminates TCP + TLS handshake time for the two heaviest asset hosts
- `preload` for the cover image reduces LCP because it's the first visible element
- `preload="none"` on video prevents the browser from speculatively fetching a large media file the user may never play

---

## Performance Evaluation Plan

### Metrics

| Metric | Tool | Target |
|---|---|---|
| JS frame rate during scroll | Flipper / React DevTools Profiler | Maintain 60fps, no drops below 45fps |
| Memory (heap) after 60s scroll | Xcode Instruments / Android Profiler | Stable, no consistent upward trend |
| Time to interactive after like/follow tap | Systrace / React Profiler "Commit" duration | < 16ms commit time |
| FlatList re-render count per interaction | React DevTools highlight updates | Only 1 card re-renders per tap |
| WebView LCP | Lighthouse / Chrome DevTools | Reduce LCP by ≥ 20% |

### Before vs After Procedure

1. Build a release (not dev) bundle — dev mode adds significant overhead
2. Run on a mid-range physical device (not simulator)
3. Scroll through 40 videos continuously, record frame rate
4. Tap Like 10 times rapidly, observe commit durations in profiler
5. Leave the app for 30 seconds, return, measure re-mount behaviour
6. Compare heap snapshots at t=0 and t=60s scroll

### What counts as meaningful improvement

- No frame drops below 45fps during continuous scroll (vs frequent drops in original)
- Memory growth flattens after initial render (vs linear growth in original)
- Like/Follow commit time < 16ms (vs ~50–200ms for 120-item map in original)

---

## Trade-offs & What Remains Imperfect

- **`interactions` Map is still copied on each update** (`new Map(prev)`). For very large feeds this could be replaced with `useReducer` + immer or a normalised store (Zustand / Redux). Not done here to keep the scope focused.
- **No actual visibility-based video pause beyond `isCurrent`** — in production, a more granular intersection observer or `onViewableItemsChanged` with `minimumViewTime` would improve battery usage.
- **No error boundary** around `<Video>` — a failed video URL would crash the card silently.
- **No pagination** — the 120-item mock list is static. Real feeds would use cursor-based infinite scroll with stale item eviction.

---

## Personal Engineering Reflection

**Chosen optimization: Separating interaction state from feed data**

**Problem it solved:** Every like/follow action was mutating the `videos` array, which caused FlatList to diff and re-render all currently mounted cards. On a mid-range device with `windowSize` still at default, this meant ~10 full-screen video cards re-rendering simultaneously on a single tap — the most likely cause of the "visible pause" symptom.

**Why this solution:** A `Map<id, InteractionState>` gives O(1) targeted updates that do not touch the immutable feed array. Combined with `React.memo` on `VideoCard`, React's reconciler skips all unaffected cards entirely.

**Alternatives rejected:**
- Lifting `liked`/`followed` into each card's local state — would lose the ability to sync state when the same video appears in multiple contexts (e.g. profile page)
- Redux/Zustand — correct for a real app, but introduces meaningful boilerplate for a scoped assessment

**Trade-offs introduced:** The `Map` is still immutable-updated (full copy on each write) to stay compatible with React's state model. This is O(n) in the number of unique videos that have been interacted with. Acceptable for this scale; a real production feed would use a normalised atom-based store.

---

## Time Log

| Date | Work Completed | Time Spent |
|---|---|---|
| 2026-04-29 | Codebase audit, issue identification and prioritisation | 1.5h |
| 2026-04-29 | Architecture redesign, VideoFeedScreen refactor | 2h |
| 2026-04-29 | WebView optimisation, README, evaluation plan | 1h |

**Total: ~4.5 hours**
