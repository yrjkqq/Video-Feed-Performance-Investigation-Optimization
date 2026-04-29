import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  FlatList,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewToken,
} from 'react-native';
import Video from 'react-native-video';

// ─── Types ───────────────────────────────────────────────────────────────────

type VideoItem = {
  id: string;
  authorName: string;
  authorAvatar: string;
  videoUrl: string;
  thumbnailUrl: string;
  title: string;
  likeCount: number;
};

// Interaction state is separated from feed data to avoid polluting list
// references and triggering broad re-renders on every like/follow action.
type InteractionState = {
  liked: boolean;
  followed: boolean;
};

// ─── Constants ────────────────────────────────────────────────────────────────

const { height: SCREEN_HEIGHT } = Dimensions.get('window');

const mockVideos: VideoItem[] = Array.from({ length: 120 }).map((_, i) => ({
  id: `video_${i}`,
  authorName: `Creator ${i}`,
  authorAvatar: `https://placehold.co/80x80?text=${i}`,
  videoUrl: `https://media.example.com/video-${i}.mp4`,
  thumbnailUrl: `https://cdn.example.com/thumb-${i}.jpg`,
  title: `Video title ${i}`,
  likeCount: Math.floor(Math.random() * 5000),
}));

// ─── VideoCard ────────────────────────────────────────────────────────────────

type VideoCardProps = {
  item: VideoItem;
  isCurrent: boolean;
  isVisible: boolean;
  interaction: InteractionState;
  onLike: (id: string) => void;
  onFollow: (id: string) => void;
  onOpenComments: (id: string) => void;
};

// Memoised so FlatList only re-renders the card whose interaction changed,
// not the entire 120-item list.
const VideoCard = React.memo(
  ({
    item,
    isCurrent,
    isVisible,
    interaction,
    onLike,
    onFollow,
    onOpenComments,
  }: VideoCardProps) => {
    const likeCount = interaction.liked
      ? item.likeCount + 1
      : item.likeCount;

    return (
      <View style={styles.card}>
        {isVisible ? (
          <Video
            source={{ uri: item.videoUrl }}
            style={StyleSheet.absoluteFill}
            paused={!isCurrent}
            repeat
            resizeMode="cover"
            // Prevents audio from blocking background playback on iOS
            ignoreSilentSwitch="ignore"
          />
        ) : (
          <Image
            source={{ uri: item.thumbnailUrl }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
          />
        )}

        <View style={styles.overlay}>
          <Text style={styles.title} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={styles.author}>{item.authorName}</Text>

          <View style={styles.actions}>
            <TouchableOpacity
              onPress={() => onLike(item.id)}
              accessibilityRole="button"
              accessibilityLabel={
                interaction.liked
                  ? `Unlike. ${likeCount} likes`
                  : `Like. ${likeCount} likes`
              }
              accessibilityState={{ selected: interaction.liked }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.actionText}>
                {interaction.liked ? '❤️' : '🤍'} {likeCount}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => onFollow(item.id)}
              accessibilityRole="button"
              accessibilityLabel={
                interaction.followed ? 'Unfollow creator' : 'Follow creator'
              }
              accessibilityState={{ selected: interaction.followed }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.actionText}>
                {interaction.followed ? 'Following' : 'Follow'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => onOpenComments(item.id)}
              accessibilityRole="button"
              accessibilityLabel="Open comments"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.actionText}>💬 Comments</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  },
);

// ─── CommentsModal ────────────────────────────────────────────────────────────

type CommentsModalProps = {
  visible: boolean;
  videoId: string | null;
  onClose: () => void;
};

// Lazy-mounted: only renders DOM when opened, avoids hidden modal overhead.
const CommentsModal = React.memo(({ visible, videoId, onClose }: CommentsModalProps) => (
  <Modal
    visible={visible}
    animationType="slide"
    onRequestClose={onClose}
    accessibilityViewIsModal
  >
    <View style={styles.modalContainer}>
      <Text style={styles.modalTitle}>Comments for {videoId}</Text>
      <TouchableOpacity
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close comments"
      >
        <Text style={styles.closeButton}>Close</Text>
      </TouchableOpacity>
    </View>
  </Modal>
));

// ─── VideoFeedScreen ──────────────────────────────────────────────────────────

export default function VideoFeedScreen() {
  // Interaction state is stored separately from feed data.
  // A Map keyed by video id gives O(1) reads and writes without touching
  // the feed array, so toggleLike/toggleFollow never trigger FlatList re-renders.
  const [interactions, setInteractions] = useState<Map<string, InteractionState>>(
    () => new Map(mockVideos.map((v) => [v.id, { liked: false, followed: false }])),
  );

  const [currentVideoId, setCurrentVideoId] = useState<string | null>(null);

  // Set gives O(1) `has()` lookups vs Array.includes which is O(n).
  const [visibleIds, setVisibleIds] = useState<Set<string>>(new Set());

  const [commentVideoId, setCommentVideoId] = useState<string | null>(null);
  const [commentVisible, setCommentVisible] = useState(false);

  // Stable callback ref required by FlatList — recreating it on every render
  // causes FlatList to re-register the handler and triggers unnecessary updates.
  const viewabilityConfig = useRef({ viewAreaCoveragePercentThreshold: 50 });

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      const ids = new Set(viewableItems.map((v) => v.item.id as string));
      setVisibleIds(ids);
      setCurrentVideoId(viewableItems[0]?.item.id ?? null);
    },
    [],
  );

  const toggleLike = useCallback((id: string) => {
    setInteractions((prev) => {
      const next = new Map(prev);
      const cur = next.get(id)!;
      next.set(id, { ...cur, liked: !cur.liked });
      return next;
    });
  }, []);

  const toggleFollow = useCallback((id: string) => {
    setInteractions((prev) => {
      const next = new Map(prev);
      const cur = next.get(id)!;
      next.set(id, { ...cur, followed: !cur.followed });
      return next;
    });
  }, []);

  const openComments = useCallback((id: string) => {
    setCommentVideoId(id);
    setCommentVisible(true);
  }, []);

  const closeComments = useCallback(() => setCommentVisible(false), []);

  const renderItem = useCallback(
    ({ item }: { item: VideoItem }) => (
      <VideoCard
        item={item}
        isCurrent={currentVideoId === item.id}
        isVisible={visibleIds.has(item.id)}
        interaction={interactions.get(item.id)!}
        onLike={toggleLike}
        onFollow={toggleFollow}
        onOpenComments={openComments}
      />
    ),
    [currentVideoId, visibleIds, interactions, toggleLike, toggleFollow, openComments],
  );

  return (
    <View style={styles.container}>
      <FlatList
        data={mockVideos}
        pagingEnabled
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        onViewableItemsChanged={handleViewableItemsChanged}
        viewabilityConfig={viewabilityConfig.current}
        // Limit off-screen renders: only keep 3 screens worth of content in memory
        windowSize={3}
        // Render 2 items per batch to balance smoothness vs memory
        maxToRenderPerBatch={2}
        initialNumToRender={2}
        removeClippedSubviews
        showsVerticalScrollIndicator={false}
      />

      <CommentsModal
        visible={commentVisible}
        videoId={commentVideoId}
        onClose={closeComments}
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

// StyleSheet.create hoists style objects outside the render path.
// Inline style objects ( style={{ ... }} ) are recreated on every render.
const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  card: {
    height: SCREEN_HEIGHT,
    backgroundColor: '#000',
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'flex-end',
    padding: 16,
    paddingBottom: 60,
    // Semi-transparent gradient feel without an extra library
    backgroundColor: 'rgba(0,0,0,0.2)',
  },
  title: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 4,
  },
  author: {
    color: '#fff',
    marginBottom: 12,
  },
  actions: {
    flexDirection: 'row',
    gap: 16,
  },
  actionText: {
    color: '#fff',
    fontSize: 15,
  },
  modalContainer: {
    flex: 1,
    padding: 24,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 16,
  },
  closeButton: {
    fontSize: 16,
    color: '#007AFF',
  },
});
