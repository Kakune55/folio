package storage

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNativePreview(t *testing.T) {
	s, root := testStore(t)
	for _, tc := range []struct{ name, header, media string }{
		{"a.mp4", "\x00\x00\x00\x10ftypisom\x00\x00\x00\x00", "video/mp4"},
		{"a.mov", "\x00\x00\x00\x10ftypqt  \x00\x00\x00\x00", "video/quicktime"},
		{"a.webm", "\x1a\x45\xdf\xa3\x87\x42\x82\x84webm", "video/webm"},
		{"a.M4A", "\x00\x00\x00\x10ftypM4A \x00\x00\x00\x00", "audio/mp4"},
		{"a.mp3", "ID3\x04\x00\x00\x00\x00\x00\x00", "audio/mpeg"},
		{"b.mp3", "\xff\xfb\x90\x64", "audio/mpeg"},
		{"a.wav", "RIFF\x04\x00\x00\x00WAVE", "audio/wav"},
		{"a.ogg", "OggS\x00", "audio/ogg"},
		{"a.flac", "fLaC\x00", "audio/flac"},
		{"fake.mp4", "<script>alert(1)</script>", ""},
		{"fake.wav", "RIFF\x00\x00\x00\x00WEBP", ""},
		{"fake.html", "ID3\x00", ""},
		{"fake.svg", "%PDF-", ""},
		{"fake.ico", "\x00\x00\x01\x00\xff\xff", ""},
		{"fake.avif", "\x00\x00\x00\x00ftypavif\x00\x00\x00\x00", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := []byte(tc.header)
			if err := os.WriteFile(filepath.Join(root, tc.name), data, 0600); err != nil {
				t.Fatal(err)
			}
			m, err := metadataBytes(tc.name, data, time.Time{}, DefaultLimits)
			if err != nil {
				t.Fatal(err)
			}
			f, local, err := s.OpenDownload(tc.name, true)
			if f != nil {
				defer f.Close()
			}
			if tc.media == "" {
				if m.CanPreview() || !isCode(err, "preview_unavailable") {
					t.Fatal(m, local, err)
				}
			} else if err != nil || !m.CanPreview() || m.MediaType != tc.media || local.MediaType != tc.media {
				t.Fatal(m, local, err)
			}
		})
	}
}

func TestNativeImageLimits(t *testing.T) {
	limits := DefaultLimits
	limits.ImagePixels = 255
	for _, ext := range []string{"avif", "bmp", "ico"} {
		name := "native." + ext
		data, err := os.ReadFile(filepath.Join("..", "..", "..", "frontend", "tests", "fixtures", name))
		if err != nil {
			t.Fatal(err)
		}
		media := imageType(data)
		if media == "" || attachmentLimit(name, data, limits) != limits.Image ||
			!validImage(bytes.NewReader(data), media, int64(len(data)), 256) ||
			validImage(bytes.NewReader(data), media, int64(len(data)), limits.ImagePixels) {
			t.Fatal(name, media)
		}
	}
}
