import AVFoundation
import ClerkKit
import PhotosUI
import SwiftUI
import UIKit

struct NativeHypeCardMediaItem: Codable, Identifiable, Sendable {
    let id: String
    let mediaType: String
    let mediaUrl: String?
    let contentType: String
    let size: Int?
    let durationMs: Int?
    let createdAt: String
}

struct NativeHypeCardMediaState: Decodable {
    let items: [NativeHypeCardMediaItem]
    let photoLimit: Int
    let paid: Bool
}

private struct NativeHypeCardMediaDeleteBody: Encodable {
    let confirm: Bool = true
}

extension SupporterHomeAPI {
    @MainActor
    static func fetchHypeCardMedia(clerk: Clerk) async throws -> NativeHypeCardMediaState {
        let data = try await NativeAccountLinkClient().getAuthoritativeData(
            "supporter/hype-card/media", clerk: clerk
        )
        return try JSONDecoder().decode(NativeHypeCardMediaState.self, from: data)
    }

    @MainActor
    static func saveHypeCardMedia(
        _ data: Data,
        contentType: String,
        mediaType: String,
        durationMs: Int? = nil,
        clerk: Clerk
    ) async throws {
        _ = try await NativeAccountLinkClient().uploadHypeCardMedia(
            data,
            contentType: contentType,
            mediaType: mediaType,
            durationMs: durationMs,
            clerk: clerk
        )
    }

    @MainActor
    static func removeHypeCardMedia(_ id: String, clerk: Clerk) async throws {
        _ = try await NativeAccountLinkClient().postData(
            "supporter/hype-card/media/\(id)",
            body: NativeHypeCardMediaDeleteBody(),
            method: "DELETE",
            clerk: clerk
        )
    }
}

struct NativeHypeCardMediaSection: View {
    let clerk: Clerk
    var onChanged: (() -> Void)? = nil

    @State private var media: NativeHypeCardMediaState?
    @State private var photoSelection: PhotosPickerItem?
    @State private var videoSelection: PhotosPickerItem?
    @State private var loading = true
    @State private var working = false
    @State private var errorMessage: String?
    @State private var removalTarget: NativeHypeCardMediaItem?

    private var photos: [NativeHypeCardMediaItem] {
        media?.items.filter { $0.mediaType == "photo" } ?? []
    }

    private var video: NativeHypeCardMediaItem? {
        media?.items.first { $0.mediaType == "video" }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: "photo.on.rectangle.angled")
                    .foregroundStyle(SupporterHomeColors.accent)
                Text("Media")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(.white)
                Spacer()
                Button {
                    Task { await load() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .foregroundStyle(SupporterHomeColors.accentText)
                }
                .accessibilityLabel("Refresh HYPE Card Media")
                .accessibilityIdentifier("native-hype-card-media-refresh")
            }

            Text("Add photos and one replaceable video clip to your HYPE Card.")
                .font(.subheadline)
                .foregroundStyle(SupporterHomeColors.muted)

            if loading {
                ProgressView("Loading Media")
                    .tint(SupporterHomeColors.accent)
                    .foregroundStyle(SupporterHomeColors.muted)
            } else if let media {
                Text("\(photos.count) of \(media.photoLimit) gallery photos")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(SupporterHomeColors.accentText)
                    .accessibilityIdentifier("native-hype-card-media-photo-count")

                if photos.isEmpty {
                    Label("Your gallery photos will appear here.", systemImage: "photo")
                        .font(.subheadline)
                        .foregroundStyle(SupporterHomeColors.muted)
                } else {
                    ForEach(Array(photos.enumerated()), id: \.element.id) { index, item in
                        mediaRow(item, title: "Photo \(index + 1)", symbol: "photo")
                    }
                }

                PhotosPicker(
                    selection: $photoSelection,
                    matching: .images,
                    preferredItemEncoding: .compatible
                ) {
                    Label(photos.count >= media.photoLimit ? "Photo limit reached" : "Add gallery photo",
                          systemImage: "plus")
                        .font(.headline)
                        .foregroundStyle(SupporterHomeColors.background)
                        .frame(maxWidth: .infinity, minHeight: 46)
                        .background(
                            photos.count >= media.photoLimit || working
                                ? SupporterHomeColors.muted
                                : SupporterHomeColors.accent,
                            in: RoundedRectangle(cornerRadius: 13)
                        )
                }
                .buttonStyle(.plain)
                .disabled(photos.count >= media.photoLimit || working)
                .accessibilityIdentifier("native-hype-card-media-add-photo")

                Divider().overlay(.white.opacity(0.12))

                if let video {
                    mediaRow(video, title: "One video clip", symbol: "play.rectangle")
                } else {
                    Label("No video clip added.", systemImage: "play.rectangle")
                        .font(.subheadline)
                        .foregroundStyle(SupporterHomeColors.muted)
                }

                if media.paid {
                    PhotosPicker(
                        selection: $videoSelection,
                        matching: .videos,
                        preferredItemEncoding: .compatible
                    ) {
                        Label(video == nil ? "Add video clip" : "Replace video clip",
                              systemImage: "arrow.triangle.2.circlepath")
                            .font(.headline)
                            .foregroundStyle(SupporterHomeColors.background)
                            .frame(maxWidth: .infinity, minHeight: 46)
                            .background(SupporterHomeColors.accent, in: RoundedRectangle(cornerRadius: 13))
                    }
                    .buttonStyle(.plain)
                    .disabled(working)
                    .accessibilityIdentifier("native-hype-card-media-add-video")
                    Text("One video at a time · up to 60 seconds. You can replace it whenever you want.")
                        .font(.footnote)
                        .foregroundStyle(SupporterHomeColors.muted)
                } else {
                    Label("One video clip is included with a paid plan.", systemImage: "lock.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(SupporterHomeColors.muted)
                        .accessibilityIdentifier("native-hype-card-media-video-locked")
                }
            }

            if working {
                ProgressView("Saving Media…")
                    .tint(SupporterHomeColors.accent)
                    .foregroundStyle(SupporterHomeColors.muted)
            }
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color(red: 1, green: 0.68, blue: 0.68))
                    .accessibilityIdentifier("native-hype-card-media-error")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SupporterHomeColors.panel, in: RoundedRectangle(cornerRadius: 20))
        .supporterSurfaceShadow()
        .task { await load() }
        .onChange(of: photoSelection) { _, item in
            guard let item else { return }
            Task { await uploadPhoto(item) }
        }
        .onChange(of: videoSelection) { _, item in
            guard let item else { return }
            Task { await uploadVideo(item) }
        }
        .confirmationDialog(
            "Remove this HYPE Card media?",
            isPresented: Binding(
                get: { removalTarget != nil },
                set: { if !$0 { removalTarget = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) {
                guard let removalTarget else { return }
                Task { await remove(removalTarget) }
            }
        } message: {
            Text("This only removes the selected item from the HYPE Card.")
        }
        .accessibilityIdentifier("native-hype-card-media-editor")
    }

    private func mediaRow(_ item: NativeHypeCardMediaItem, title: String, symbol: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.headline)
                .foregroundStyle(SupporterHomeColors.accent)
                .frame(width: 38, height: 38)
                .background(SupporterHomeColors.background, in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                if item.mediaType == "video", let durationMs = item.durationMs {
                    Text("\(max(1, durationMs / 1_000)) sec")
                        .font(.caption)
                        .foregroundStyle(SupporterHomeColors.muted)
                } else {
                    Text("Saved to your HYPE Card")
                        .font(.caption)
                        .foregroundStyle(SupporterHomeColors.muted)
                }
            }
            Spacer(minLength: 8)
            Button(role: .destructive) {
                removalTarget = item
            } label: {
                Image(systemName: "trash")
                    .foregroundStyle(Color(red: 1, green: 0.65, blue: 0.65))
                    .frame(width: 42, height: 42)
            }
            .disabled(working)
            .accessibilityLabel("Remove \(title)")
            .accessibilityIdentifier("native-hype-card-media-remove-\(item.id)")
        }
        .padding(10)
        .background(SupporterHomeColors.background.opacity(0.55), in: RoundedRectangle(cornerRadius: 14))
    }

    @MainActor
    private func load() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            media = try await SupporterHomeAPI.fetchHypeCardMedia(clerk: clerk)
        } catch {
            media = nil
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func uploadPhoto(_ item: PhotosPickerItem) async {
        photoSelection = nil
        guard !working else { return }
        working = true
        errorMessage = nil
        defer { working = false }
        do {
            guard let source = try await item.loadTransferable(type: Data.self),
                  let image = UIImage(data: source),
                  let prepared = Self.preparePhotoData(image) else {
                throw NativeAccountLinkError.message("Choose a JPG, PNG, or WebP photo up to 5 MB.")
            }
            try await SupporterHomeAPI.saveHypeCardMedia(
                prepared, contentType: "image/jpeg", mediaType: "photo", clerk: clerk
            )
            await load()
            onChanged?()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private static func preparePhotoData(_ image: UIImage) -> Data? {
        let maxDimension: CGFloat = 2048
        let longestEdge = max(image.size.width, image.size.height)
        let scaled: UIImage
        if longestEdge > maxDimension, longestEdge > 0 {
            let ratio = maxDimension / longestEdge
            let targetSize = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            scaled = UIGraphicsImageRenderer(size: targetSize, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: targetSize))
            }
        } else {
            scaled = image
        }
        for quality in [0.84, 0.72, 0.58] as [CGFloat] {
            if let data = scaled.jpegData(compressionQuality: quality), data.count <= 5 * 1024 * 1024 {
                return data
            }
        }
        return nil
    }

    @MainActor
    private func uploadVideo(_ item: PhotosPickerItem) async {
        videoSelection = nil
        guard !working else { return }
        working = true
        errorMessage = nil
        defer { working = false }
        let sourceURL = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathExtension("mov")
        let outputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathExtension("mp4")
        defer {
            try? FileManager.default.removeItem(at: sourceURL)
            try? FileManager.default.removeItem(at: outputURL)
        }
        do {
            guard let source = try await item.loadTransferable(type: Data.self) else {
                throw NativeAccountLinkError.message("The selected video couldn’t be opened.")
            }
            try source.write(to: sourceURL, options: .atomic)
            let asset = AVURLAsset(url: sourceURL)
            let duration = CMTimeGetSeconds(try await asset.load(.duration))
            guard duration.isFinite, duration > 0, duration <= 60 else {
                throw NativeAccountLinkError.message("Choose a video clip that is no longer than 60 seconds.")
            }
            guard !(try await asset.loadTracks(withMediaType: .audio)).isEmpty else {
                throw NativeAccountLinkError.message("Choose a video that includes audio.")
            }
            var exportedSize: Int?
            for preset in [AVAssetExportPreset1280x720, AVAssetExportPresetMediumQuality] {
                try? FileManager.default.removeItem(at: outputURL)
                guard let exporter = AVAssetExportSession(asset: asset, presetName: preset),
                      exporter.supportedFileTypes.contains(.mp4) else { continue }
                exporter.outputURL = outputURL
                exporter.outputFileType = .mp4
                exporter.shouldOptimizeForNetworkUse = true
                await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                    exporter.exportAsynchronously { continuation.resume() }
                }
                guard exporter.status == .completed else { continue }
                let attributes = try FileManager.default.attributesOfItem(atPath: outputURL.path)
                if let size = (attributes[.size] as? NSNumber)?.intValue {
                    exportedSize = size
                    if size <= 35 * 1024 * 1024 { break }
                }
            }
            guard let size = exportedSize else {
                throw NativeAccountLinkError.message("The video couldn’t be prepared. Choose a different clip and try again.")
            }
            guard size <= 35 * 1024 * 1024 else {
                throw NativeAccountLinkError.message("Choose an MP4 video smaller than 35 MB.")
            }
            let videoData = try Data(contentsOf: outputURL, options: .mappedIfSafe)
            try await SupporterHomeAPI.saveHypeCardMedia(
                videoData,
                contentType: "video/mp4",
                mediaType: "video",
                durationMs: Int((duration * 1_000).rounded()),
                clerk: clerk
            )
            await load()
            onChanged?()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func remove(_ item: NativeHypeCardMediaItem) async {
        removalTarget = nil
        guard !working else { return }
        working = true
        errorMessage = nil
        defer { working = false }
        do {
            try await SupporterHomeAPI.removeHypeCardMedia(item.id, clerk: clerk)
            await load()
            onChanged?()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
