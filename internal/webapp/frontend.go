package webapp

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

type frontendAsset struct {
	content     []byte
	contentType string
	etag        string
	gzipContent []byte
	gzipETag    string
}

type embeddedFrontend struct {
	static fs.FS
	public map[string]frontendAsset
}

var loadEmbeddedFrontend = sync.OnceValues(func() (embeddedFrontend, error) {
	static, err := fs.Sub(webFiles, "web")
	if err != nil {
		return embeddedFrontend{}, fmt.Errorf("open embedded frontend: %w", err)
	}

	// Keep an explicit allowlist. Adding a file to the embedded directory
	// does not make it public, and admin.html has a separate protected route.
	assets := make(map[string]frontendAsset)
	compressor := gzip.NewWriter(nil)
	for _, name := range []string{
		"index.html", "app.js", "app.css", "admin.js", "admin.css", "favicon.svg",
		"icons.svg", "achievement-icons.svg", "language-flags.svg",
		"button-material.svg", "button-glow.svg", "button-thought.svg", "background-grain.svg",
	} {
		content, err := fs.ReadFile(static, name)
		if err != nil {
			return embeddedFrontend{}, fmt.Errorf("read embedded asset %s: %w", name, err)
		}
		asset := frontendAsset{
			content:     content,
			contentType: mime.TypeByExtension(path.Ext(name)),
			etag:        fmt.Sprintf(`"%x"`, sha256.Sum256(content)),
		}
		// Compress public files once. Only keep a second representation when it
		// saves bytes, and give it its own validator for conditional requests.
		var compressed bytes.Buffer
		compressor.Reset(&compressed)
		if _, err := compressor.Write(content); err != nil {
			return embeddedFrontend{}, fmt.Errorf("compress embedded asset %s: %w", name, err)
		}
		if err := compressor.Close(); err != nil {
			return embeddedFrontend{}, fmt.Errorf("finish compressing embedded asset %s: %w", name, err)
		}
		if compressed.Len() < len(content) {
			asset.gzipContent = compressed.Bytes()
			asset.gzipETag = fmt.Sprintf(`"%x"`, sha256.Sum256(asset.gzipContent))
		}
		assets[name] = asset
	}
	return embeddedFrontend{static: static, public: assets}, nil
})

func acceptsGzip(headers []string) bool {
	gzipQuality, wildcard, identity := -1.0, 0.0, 0.0
	for _, header := range headers {
		for entry := range strings.SplitSeq(header, ",") {
			name, parameter, hasParameter := strings.Cut(entry, ";")
			quality := 1.0
			if hasParameter {
				key, value, ok := strings.Cut(parameter, "=")
				if !ok || !strings.EqualFold(strings.TrimSpace(key), "q") {
					continue
				}
				parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				if err != nil || !(parsed >= 0 && parsed <= 1) {
					continue
				}
				quality = parsed
			}
			switch strings.ToLower(strings.TrimSpace(name)) {
			case "gzip":
				gzipQuality = quality
			case "*":
				wildcard = quality
			case "identity":
				identity = quality
			}
		}
	}
	if gzipQuality < 0 {
		gzipQuality = wildcard
	}
	return gzipQuality > 0 && gzipQuality >= identity
}

func publicAssetName(requestPath string) string {
	name := strings.TrimPrefix(path.Clean(requestPath), "/")
	if name == "." || name == "" {
		return "index.html"
	}
	return name
}

func (a *App) frontend(w http.ResponseWriter, r *http.Request) {
	name := publicAssetName(r.URL.Path)
	asset, ok := a.publicAssets[name]
	if !ok {
		http.NotFound(w, r)
		return
	}
	// Stable URLs must revalidate on each navigation. Content tags let the
	// browser reuse unchanged files across visits and deployments.
	w.Header().Set("Cache-Control", "no-cache")
	content, etag := asset.content, asset.etag
	if asset.gzipContent != nil {
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r.Header.Values("Accept-Encoding")) {
			content, etag = asset.gzipContent, asset.gzipETag
			w.Header().Set("Content-Encoding", "gzip")
		}
	}
	w.Header().Set("ETag", etag)
	if asset.contentType != "" {
		w.Header().Set("Content-Type", asset.contentType)
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(content))
}
