package storage

import (
	"bytes"
	"encoding/binary"
	"image"
	"io"
	"net/http"
	"path"
	"strings"

	_ "golang.org/x/image/bmp"
)

func (m *Metadata) CanPreview() bool {
	switch m.Viewer {
	case "image", "pdf", "audio", "video":
		return true
	}
	return false
}

func mediaHeader(ext string, b []byte) string {
	switch ext {
	case ".mp3":
		if bytes.HasPrefix(b, []byte("ID3")) || len(b) >= 4 && b[0] == 0xff && b[1]&0xe6 == 0xe2 && b[2]&0xf0 != 0xf0 && b[2]&12 != 12 {
			return "audio/mpeg"
		}
	case ".wav":
		if len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE" {
			return "audio/wav"
		}
	case ".ogg", ".oga", ".opus":
		if bytes.HasPrefix(b, []byte("OggS\x00")) {
			return "audio/ogg"
		}
	case ".flac":
		if bytes.HasPrefix(b, []byte("fLaC")) {
			return "audio/flac"
		}
	case ".webm":
		if bytes.HasPrefix(b, []byte("\x1a\x45\xdf\xa3")) && bytes.Contains(b, []byte("webm")) {
			return "video/webm"
		}
	case ".mp4", ".m4a", ".mov":
		if len(b) < 16 || string(b[4:8]) != "ftyp" || binary.BigEndian.Uint32(b) < 16 {
			return ""
		}
		switch string(b[8:12]) {
		case "qt  ":
			if ext == ".mov" {
				return "video/quicktime"
			}
		case "isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4A ", "M4V ", "dash":
			if ext == ".m4a" {
				return "audio/mp4"
			}
			return "video/mp4"
		}
	}
	return ""
}

func (m *Metadata) classifyMedia(header []byte, limits Limits) bool {
	if m.Size > limits.Attachment {
		return false
	}
	media := mediaHeader(strings.ToLower(path.Ext(m.Path)), header)
	if media == "" {
		return false
	}
	m.Viewer, _, _ = strings.Cut(media, "/")
	m.MediaType = media
	return true
}

func imageType(data []byte) string {
	if len(data) >= 16 && string(data[4:8]) == "ftyp" && (string(data[8:12]) == "avif" || string(data[8:12]) == "avis") {
		return "image/avif"
	}
	if bytes.HasPrefix(data, []byte{0, 0, 1, 0}) {
		return "image/x-icon"
	}
	media := http.DetectContentType(data)
	switch media {
	case "image/bmp":
		if len(data) < 18 || !bytes.Equal(data[6:10], []byte{0, 0, 0, 0}) {
			return ""
		}
		return media
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return media
	}
	return ""
}

func validImage(r io.Reader, media string, size, pixels int64) bool {
	fits := func(w, h int64) bool { return w > 0 && h > 0 && w <= pixels/h }
	switch media {
	case "image/x-icon":
		data, err := io.ReadAll(io.LimitReader(r, 1<<20))
		if err != nil || len(data) < 6 {
			return false
		}
		le := binary.LittleEndian
		count := int64(le.Uint16(data[4:]))
		if count == 0 || count > 256 || 6+count*16 > int64(len(data)) {
			return false
		}
		for i := range count {
			entry := data[6+i*16:]
			// ICO 目录的零值表示 256 像素。
			w, h := int64(entry[0]-1)+1, int64(entry[1]-1)+1
			n, off := int64(le.Uint32(entry[8:])), int64(le.Uint32(entry[12:]))
			if !fits(w, h) || off < 6+16*count || n < 24 || off+n > size || off+24 > int64(len(data)) {
				return false
			}
			// 同时核对内嵌 PNG 或 DIB，防止目录伪造较小的尺寸。
			img := data[off:]
			if bytes.HasPrefix(img, []byte("\x89PNG\r\n\x1a\n")) {
				if int64(binary.BigEndian.Uint32(img[16:])) != w || int64(binary.BigEndian.Uint32(img[20:])) != h {
					return false
				}
			} else if le.Uint32(img) < 40 || int64(le.Uint32(img[4:])) != w || int64(le.Uint32(img[8:])) != 2*h {
				return false
			}
		}
		return true
	case "image/avif":
		// 仅读取有界的容器元数据，逐个验证图像尺寸，不解码像素。
		data, err := io.ReadAll(io.LimitReader(r, 1<<20))
		if err != nil {
			return false
		}
		for _, kind := range []string{"meta", "iprp", "ipco"} {
			data = avifBox(data, kind)
			if kind == "meta" && len(data) >= 4 {
				data = data[4:]
			}
		}
		found := false
		for len(data) > 0 {
			box, rest := nextBox(data)
			if box == nil {
				return false
			}
			if string(box[4:8]) == "ispe" {
				if len(box) != 20 || !fits(int64(binary.BigEndian.Uint32(box[12:])), int64(binary.BigEndian.Uint32(box[16:]))) {
					return false
				}
				found = true
			}
			data = rest
		}
		return found
	}
	cfg, _, err := image.DecodeConfig(r)
	return err == nil && fits(int64(cfg.Width), int64(cfg.Height))
}

func nextBox(data []byte) ([]byte, []byte) {
	if len(data) >= 8 {
		n := int64(binary.BigEndian.Uint32(data))
		if n >= 8 && n <= int64(len(data)) {
			return data[:n], data[n:]
		}
	}
	return nil, nil
}

func avifBox(data []byte, kind string) []byte {
	for len(data) > 0 {
		box, rest := nextBox(data)
		if box == nil {
			break
		}
		if string(box[4:8]) == kind {
			return box[8:]
		}
		data = rest
	}
	return nil
}
