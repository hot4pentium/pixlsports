import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ImagePlus, LockKeyhole, Trash2, Upload, Video } from 'lucide-react';
import {
  getGetAccountAccessQueryKey,
  getGetAthleteFanCardQueryKey,
  getGetAthleteInviteQueryKey,
  getListAthleteInvitesQueryKey,
  useCancelAthleteCardMediaUpload,
  useConfirmAthleteCardMedia,
  useDeleteAthleteCardMedia,
  useGetAccountAccess,
  useRequestAthleteCardMediaUploadUrl,
  type AthleteCardMediaItem,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { MAX_HOSTED_VIDEO_BYTES, monotonicProgress, prepareHypeCardShareMedia, uploadHypeCardShareMedia } from './hype-card-share';
import './hype-card-media-manager.css';

const MAX_LOCAL_VIDEO_BYTES = 120 * 1024 * 1024;
const MAX_VIDEO_DURATION_SECONDS = 60;

function errorStatus(error: unknown) {
  if (!error || typeof error !== 'object' || !('status' in error)) return 0;
  return Number((error as { status?: unknown }).status) || 0;
}

export function HypeCardMediaManager({
  inviteToken,
  mediaItems: receivedMediaItems,
}: {
  inviteToken: string;
  mediaItems: AthleteCardMediaItem[];
}) {
  const queryClient = useQueryClient();
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<File | null>(null);
  const [selectedVideoUrl, setSelectedVideoUrl] = useState<string | null>(null);
  const [selectedVideoDuration, setSelectedVideoDuration] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [stage, setStage] = useState('');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'success' | 'error' | 'info'>('info');
  const requestUpload = useRequestAthleteCardMediaUploadUrl();
  const confirmUpload = useConfirmAthleteCardMedia();
  const cancelUpload = useCancelAthleteCardMediaUpload();
  const deleteMedia = useDeleteAthleteCardMedia();
  const accountAccess = useGetAccountAccess({
    query: {
      staleTime: 15_000,
      queryKey: getGetAccountAccessQueryKey(),
    },
  });
  const paid = Boolean(accountAccess.data?.paid);
  const photoLimit = paid ? 10 : 3;
  const mediaItems = receivedMediaItems ?? [];
  const photos = useMemo(
    () => mediaItems.filter((item) => item.mediaType === 'photo'),
    [mediaItems],
  );
  const featuredVideo = mediaItems.find((item) => item.mediaType === 'video') ?? null;
  const sortedMedia = useMemo(
    () => [...photos, ...(featuredVideo ? [featuredVideo] : [])],
    [featuredVideo, photos],
  );
  const remainingPhotos = Math.max(0, photoLimit - photos.length);

  useEffect(() => () => {
    abortRef.current?.abort();
    if (selectedVideoUrl) URL.revokeObjectURL(selectedVideoUrl);
  }, [selectedVideoUrl]);

  const refreshMedia = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getListAthleteInvitesQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetAthleteInviteQueryKey(inviteToken) }),
      queryClient.invalidateQueries({ queryKey: getGetAthleteFanCardQueryKey(inviteToken) }),
    ]);
  };

  const cancelClaim = async (uploadClaimId: string | null) => {
    if (!uploadClaimId) return;
    try {
      await cancelUpload.mutateAsync({ inviteToken, uploadClaimId });
    } catch {
      // Confirmation may already have consumed this claim.
    }
  };

  const handlePhotoSelection = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;
    if (accountAccess.isError || accountAccess.isLoading) {
      setMessage('Upload limits are not available yet. Try again in a moment.');
      setMessageKind('error');
      return;
    }
    const candidates = files.slice(0, remainingPhotos);
    if (!candidates.length) {
      setMessage(`This card already has ${photoLimit} photos. Remove one or change your plan to add more.`);
      setMessageKind('error');
      return;
    }
    if (candidates.some((file) => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)) {
      setMessage('Choose JPG, PNG, or WebP photos up to 5 MB each.');
      setMessageKind('error');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setMessage('');
    setMessageKind('info');
    setProgress(0);
    let completed = 0;
    try {
      for (const [index, file] of candidates.entries()) {
        if (controller.signal.aborted) throw new DOMException('Upload cancelled.', 'AbortError');
        setStage(`Uploading photo ${index + 1} of ${candidates.length}…`);
        let claimId: string | null = null;
        try {
          const requested = await requestUpload.mutateAsync({
            inviteToken,
            data: { mediaType: 'photo', contentType: file.type, size: file.size },
          });
          claimId = requested.uploadClaimId;
          await uploadHypeCardShareMedia(
            requested.uploadUrl,
            file,
            file.type,
            controller.signal,
            (value) => setProgress((current) => monotonicProgress(current, (completed + value) / candidates.length)),
          );
          await confirmUpload.mutateAsync({
            inviteToken,
            data: { uploadClaimId: requested.uploadClaimId },
          });
          claimId = null;
          completed += 1;
        } catch (error) {
          await cancelClaim(claimId);
          throw error;
        }
      }
      setMessage(files.length > candidates.length
        ? `${completed} photos added. Extra selected files were skipped to keep the ${photoLimit}-photo limit.`
        : `${completed} photo${completed === 1 ? '' : 's'} added to Media.`);
      setMessageKind('success');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        setMessage('Upload cancelled. Any photos already saved are still on your card.');
      } else if (errorStatus(error) === 409) {
        setMessage('The photo limit changed. Refresh Media and try again.');
      } else {
        setMessage('The photos could not be uploaded. Check the files and try again.');
      }
      setMessageKind('error');
    } finally {
      await refreshMedia();
      setUploading(false);
      setStage('');
      abortRef.current = null;
    }
  };

  const handleVideoSelection = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = '';
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      setMessage('Choose a video file.');
      setMessageKind('error');
      return;
    }
    if (file.size > MAX_LOCAL_VIDEO_BYTES) {
      setMessage('Choose a video under 120 MB so it can be prepared on this device.');
      setMessageKind('error');
      return;
    }
    setMessage('');
    setSelectedVideo(file);
    setSelectedVideoDuration(0);
    setSelectedVideoUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return URL.createObjectURL(file);
    });
  };

  const handleVideoMetadata = () => {
    const duration = videoRef.current?.duration ?? 0;
    if (!Number.isFinite(duration) || duration <= 0) {
      setMessage('This video has an invalid duration.');
      setMessageKind('error');
      return;
    }
    setSelectedVideoDuration(duration);
    if (duration > MAX_VIDEO_DURATION_SECONDS) {
      setMessage('Choose one clip that is 60 seconds or shorter.');
      setMessageKind('error');
    } else {
      setMessage('');
    }
  };

  const saveVideo = async () => {
    const video = videoRef.current;
    if (!selectedVideo || !video || !selectedVideoDuration) {
      setMessage('Choose a video and wait for its preview to load.');
      setMessageKind('error');
      return;
    }
    if (selectedVideoDuration > MAX_VIDEO_DURATION_SECONDS) {
      setMessage('Choose one clip that is 60 seconds or shorter.');
      setMessageKind('error');
      return;
    }
    if (accountAccess.isError || accountAccess.isLoading) {
      setMessage('Upload limits are not available yet. Try again in a moment.');
      setMessageKind('error');
      return;
    }
    if (!paid) {
      setMessage('A paid plan is required to add a video to HYPE Card Media.');
      setMessageKind('error');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setMessage('');
    setMessageKind('info');
    setProgress(0.01);
    setStage('Preparing the clip on this device…');
    let claimId: string | null = null;
    try {
      const prepared = await prepareHypeCardShareMedia(
        video,
        { trimStart: 0, trimEnd: selectedVideoDuration },
        (value) => setProgress((current) => monotonicProgress(current, value * 0.7)),
        {
          signal: controller.signal,
          quality: 'compact',
          maxDurationSeconds: MAX_VIDEO_DURATION_SECONDS,
          includeAudio: true,
          requireAudio: true,
        },
      );
      if (prepared.duration > MAX_VIDEO_DURATION_SECONDS || prepared.video.size > MAX_HOSTED_VIDEO_BYTES) {
        throw new Error('The prepared clip exceeds the HYPE Card Media limit.');
      }
      const contentType = prepared.videoContentType.startsWith('video/mp4') ? 'video/mp4' : 'video/webm';
      setStage('Uploading your clip…');
      const requested = await requestUpload.mutateAsync({
        inviteToken,
        data: {
          mediaType: 'video',
          contentType,
          size: prepared.video.size,
          durationMs: Math.ceil(prepared.duration * 1000),
        },
      });
      claimId = requested.uploadClaimId;
      await uploadHypeCardShareMedia(
        requested.uploadUrl,
        prepared.video,
        contentType,
        controller.signal,
        (value) => setProgress((current) => monotonicProgress(current, 0.7 + value * 0.3)),
      );
      await confirmUpload.mutateAsync({
        inviteToken,
        data: { uploadClaimId: requested.uploadClaimId },
      });
      claimId = null;
      setMessage('Your HYPE Card video is saved. You can replace it anytime.');
      setMessageKind('success');
      setSelectedVideo(null);
      setSelectedVideoDuration(0);
      setSelectedVideoUrl((current) => {
        if (current) URL.revokeObjectURL(current);
        return null;
      });
    } catch (error) {
      await cancelClaim(claimId);
      if (error instanceof Error && error.name === 'AbortError') {
        setMessage('Video upload cancelled. Your current HYPE Card video is unchanged.');
      } else if (errorStatus(error) === 403) {
        setMessage('Your paid access changed. The existing video is unchanged.');
      } else if (errorStatus(error) === 409) {
        setMessage('The video slot or paid access changed. Your current video is unchanged.');
      } else {
        setMessage(error instanceof Error && (
          error.message.includes('60 seconds')
          || error.name === 'AudioCaptureUnavailable'
          || error.name === 'PreparationStalled'
        ) ? error.message : 'The video could not be saved. Your current video is unchanged.');
      }
      setMessageKind('error');
    } finally {
      await refreshMedia();
      setUploading(false);
      setStage('');
      abortRef.current = null;
    }
  };

  const removeMedia = async (item: AthleteCardMediaItem) => {
    const label = item.mediaType === 'photo' ? 'this photo' : 'the video clip';
    if (!window.confirm(`Remove ${label} from HYPE Card Media?`)) return;
    setMessage('');
    try {
      await deleteMedia.mutateAsync({ inviteToken, mediaId: item.id });
      await refreshMedia();
      setMessage(item.mediaType === 'photo' ? 'Photo removed from Media.' : 'Video removed from Media.');
      setMessageKind('success');
    } catch {
      setMessage('The media could not be removed. Please try again.');
      setMessageKind('error');
    }
  };

  const cancelProcessing = () => abortRef.current?.abort();
  const cannotUpload = accountAccess.isLoading || accountAccess.isError;

  return (
    <section className="hype-owner-item hype-media-manager" aria-labelledby="hype-card-media-title" data-testid="owner-item-hype-card-media">
      <div className="hype-owner-item__icon"><ImagePlus aria-hidden="true" /></div>
      <div className="hype-owner-item__copy">
        <p className="hype-owner-item__eyebrow">On your HYPE Card</p>
        <h2 id="hype-card-media-title">Media</h2>
        <p>Add photos and one replaceable video clip. The existing front-card photo is separate.</p>
      </div>

      <div className="hype-media-manager__body">
        <div className="hype-media-manager__limits">
          <p><strong>{photos.length} / {photoLimit}</strong> gallery photos</p>
          <p><strong>{featuredVideo ? '1' : '0'} / 1</strong> video · up to 60 seconds</p>
        </div>
        <p className="hype-media-manager__privacy">Media appears to visitors when your HYPE Card is public.</p>

        {sortedMedia.length > 0 && (
          <ul className="hype-media-manager__grid" aria-label="Saved HYPE Card media">
            {sortedMedia.map((item, index) => (
              <li className="hype-media-manager__tile" key={item.id}>
                {item.mediaType === 'photo' ? (
                  <img src={item.mediaUrl} alt={`HYPE Card photo ${index + 1}`} loading="lazy" />
                ) : (
                  <video src={item.mediaUrl} controls preload="metadata" aria-label="Saved HYPE Card video" />
                )}
                <button
                  type="button"
                  onClick={() => void removeMedia(item)}
                  disabled={uploading || deleteMedia.isPending}
                  aria-label={`Remove ${item.mediaType === 'photo' ? `photo ${index + 1}` : 'video'}`}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="hype-media-manager__actions">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="sr-only"
            onChange={(event) => void handlePhotoSelection(event)}
            disabled={uploading || cannotUpload || remainingPhotos === 0}
            aria-label="Choose HYPE Card photos"
            data-testid="input-hype-card-media-photos"
          />
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            disabled={uploading || cannotUpload || remainingPhotos === 0}
            data-testid="button-upload-hype-card-photos"
          >
            <ImagePlus aria-hidden="true" />
            {remainingPhotos > 0 ? `Add photos (${remainingPhotos} left)` : 'Photo limit reached'}
          </button>

          <input
            ref={videoInputRef}
            type="file"
            accept="video/*"
            className="sr-only"
            onChange={handleVideoSelection}
            disabled={uploading || cannotUpload || !paid}
            aria-label="Choose one video clip"
            data-testid="input-hype-card-media-video"
          />
          {paid ? (
            <button
              type="button"
              onClick={() => videoInputRef.current?.click()}
              disabled={uploading || cannotUpload}
              data-testid="button-choose-hype-card-video"
            >
              <Video aria-hidden="true" />
              {featuredVideo ? 'Replace video' : 'Add one video'}
            </button>
          ) : (
            <p className="hype-media-manager__locked"><LockKeyhole aria-hidden="true" /> One video clip is available with a paid plan.</p>
          )}
        </div>

        {selectedVideo && selectedVideoUrl && (
          <div className="hype-media-manager__selected">
            <video
              ref={videoRef}
              src={selectedVideoUrl}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={handleVideoMetadata}
              aria-label="Selected video preview"
            />
            <p>
              {selectedVideoDuration > 0
                ? `${Math.ceil(selectedVideoDuration)} seconds selected`
                : 'Checking clip duration…'}
            </p>
            <button
              type="button"
              onClick={() => void saveVideo()}
              disabled={uploading || cannotUpload || selectedVideoDuration <= 0 || selectedVideoDuration > MAX_VIDEO_DURATION_SECONDS}
              data-testid="button-save-hype-card-video"
            >
              <Upload aria-hidden="true" />
              {featuredVideo ? 'Save replacement' : 'Save video'}
            </button>
          </div>
        )}

        {accountAccess.isLoading && <p className="hype-media-manager__hint" role="status">Checking photo and video limits…</p>}
        {accountAccess.isError && (
          <div className="hype-media-manager__error" role="alert">
            <span>Upload limits could not be checked.</span>
            <button type="button" onClick={() => void accountAccess.refetch()}>Try again</button>
          </div>
        )}
        {uploading && (
          <div className="hype-media-manager__progress" role="status" aria-live="polite">
            <span>{stage}</span>
            <progress max={1} value={progress} aria-label="Media upload progress" />
            <button type="button" onClick={cancelProcessing}>Cancel</button>
          </div>
        )}
        <p className={`hype-media-manager__message hype-media-manager__message--${messageKind}`} role="status" aria-live="polite">
          {message}
        </p>
      </div>
    </section>
  );
}
