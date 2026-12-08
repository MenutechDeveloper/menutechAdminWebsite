/**
 * Menutech Cloudinary helpers.
 *
 * Two independent optimizations, neither of which touches stored assets:
 *  1. Delivery: rewrite a Cloudinary URL to request a smaller/compressed
 *     derivative (f_auto, q_auto:eco, w_*, srcset). The original upload is
 *     never deleted or modified, so every existing image keeps working.
 *  2. Upload: downscale and re-encode images in the browser before sending
 *     them to Cloudinary, so new uploads use less storage and bandwidth.
 *
 * This file is a classic script on purpose: it can be loaded with a script tag
 * or imported as a module. It exposes `window.MTCloudinary` plus the legacy
 * global aliases.
 */
(function (global) {
    'use strict';

    var CLOUDINARY_HOST = 'res.cloudinary.com';
    var TRANSFORMATION_PARAMS = [
        'a_', 'ac_', 'af_', 'ar_', 'b_', 'bo_', 'br_', 'c_', 'co_', 'cs_', 'd_',
        'dl_', 'dn_', 'dpr_', 'du_', 'e_', 'eo_', 'f_', 'fl_', 'fn_', 'fps_',
        'g_', 'h_', 'if_', 'ki_', 'l_', 'o_', 'p_', 'pg_', 'q_', 'r_', 'so_',
        'sp_', 'sr_', 't_', 'u_', 'vc_', 'vs_', 'w_', 'x_', 'y_', 'z_'
    ];

    var DEFAULTS = {
        maxDimension: 1920,
        quality: 0.82,
        minBytes: 350 * 1024,
        skipTypes: /^image\/(gif|svg\+xml|heic|heif)$/i
    };

    function isCloudinaryUrl(url) {
        return typeof url === 'string' && url.indexOf(CLOUDINARY_HOST) !== -1;
    }

    function splitSuffix(url) {
        var hash = '';
        var query = '';
        var base = url;
        var hashAt = base.indexOf('#');
        if (hashAt !== -1) {
            hash = base.slice(hashAt);
            base = base.slice(0, hashAt);
        }
        var queryAt = base.indexOf('?');
        if (queryAt !== -1) {
            query = base.slice(queryAt);
            base = base.slice(0, queryAt);
        }
        return { base: base, query: query, hash: hash };
    }

    // A transformation segment looks like "f_auto,q_auto:eco,w_500". Folder
    // names may also contain underscores (e.g. "menutech_assets"), so only
    // treat the segment as a transformation when every token is a known param.
    function looksLikeTransformation(segment) {
        if (!segment || segment.indexOf('_') === -1) return false;
        if (/^v\d+$/.test(segment)) return false;
        return segment.split(',').every(function (part) {
            return TRANSFORMATION_PARAMS.some(function (prefix) {
                return part.indexOf(prefix) === 0;
            });
        });
    }

    // Numeric quality is treated as a 0-1 ratio (canvas style); strings such as
    // "auto:good" or "80" pass through unchanged.
    function qualityParam(value, fallback) {
        if (value === undefined || value === null || value === '') return fallback;
        if (typeof value === 'number') {
            return String(value <= 1 ? Math.round(value * 100) : Math.round(value));
        }
        return String(value);
    }

    function optimizeUrl(url, options) {
        options = options || {};
        if (!isCloudinaryUrl(url)) return url;

        var parts = splitSuffix(url);
        var match = parts.base.match(/^(https?:\/\/res\.cloudinary\.com\/[^/]+\/)(image|video)\/upload\/(.+)$/);
        if (!match) return url;

        var prefix = match[1];
        var resourceType = match[2];
        var segments = match[3].split('/');
        if (looksLikeTransformation(segments[0])) segments.shift();
        var path = segments.join('/');
        if (!path) return url;

        var transformation = [];
        transformation.push('f_' + (options.format || 'auto'));
        transformation.push('q_' + qualityParam(options.quality, resourceType === 'video' ? 'auto' : 'auto:eco'));
        if (options.width) transformation.push('w_' + Math.round(options.width));
        if (options.height) transformation.push('h_' + Math.round(options.height));
        if (options.crop) transformation.push('c_' + options.crop);
        else if (options.width || options.height) transformation.push('c_limit');
        if (options.gravity) transformation.push('g_' + options.gravity);
        if (options.aspectRatio) transformation.push('ar_' + options.aspectRatio);
        if (options.dpr) transformation.push('dpr_' + options.dpr);
        if (resourceType === 'video') {
            if (options.startOffset !== undefined && options.startOffset !== null) {
                transformation.push('so_' + options.startOffset);
            }
            if (options.videoCodec) transformation.push('vc_' + options.videoCodec);
            if (options.streamingProfile) transformation.push('sp_' + options.streamingProfile);
        }

        var unique = transformation.filter(function (value, index, list) {
            return list.indexOf(value) === index;
        });

        return prefix + resourceType + '/upload/' + unique.join(',') + '/' + path + parts.query + parts.hash;
    }

    function srcSet(url, widths, options) {
        if (!isCloudinaryUrl(url) || !Array.isArray(widths) || widths.length === 0) return '';
        var baseOptions = Object.assign({}, options);
        delete baseOptions.dpr;
        return widths.map(function (width) {
            var itemOptions = Object.assign({}, baseOptions, { width: width });
            return optimizeUrl(url, itemOptions) + ' ' + width + 'w';
        }).join(', ');
    }

    function videoPoster(url, options) {
        if (!isCloudinaryUrl(url) || url.indexOf('/video/upload/') === -1) return '';
        var optimized = optimizeUrl(url, Object.assign({ width: 600, format: 'jpg' }, options));
        var parts = splitSuffix(optimized);
        var poster = /\.[^./]+$/.test(parts.base)
            ? parts.base.replace(/\.[^./]+$/, '.jpg')
            : parts.base + '.jpg';
        return poster + parts.query + parts.hash;
    }

    function loadBitmap(file) {
        if (typeof createImageBitmap === 'function') {
            return createImageBitmap(file, { imageOrientation: 'from-image' })
                .catch(function () { return createImageBitmap(file); });
        }
        return new Promise(function (resolve, reject) {
            var objectUrl = URL.createObjectURL(file);
            var image = new Image();
            image.onload = function () {
                URL.revokeObjectURL(objectUrl);
                resolve(image);
            };
            image.onerror = function (event) {
                URL.revokeObjectURL(objectUrl);
                reject(event);
            };
            image.src = objectUrl;
        });
    }

    function canvasToBlob(canvas, type, quality) {
        return new Promise(function (resolve) {
            if (canvas.toBlob) {
                canvas.toBlob(resolve, type, quality);
                return;
            }
            try {
                var dataUrl = canvas.toDataURL(type, quality);
                var binary = atob(dataUrl.split(',')[1]);
                var bytes = new Uint8Array(binary.length);
                for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                resolve(new Blob([bytes], { type: dataUrl.split(';')[0].split(':')[1] }));
            } catch (error) {
                resolve(null);
            }
        });
    }

    async function compressImage(file, options) {
        var config = (global.MT_CONFIG && global.MT_CONFIG.CLOUDINARY) || {};
        options = Object.assign({}, DEFAULTS, {
            maxDimension: config.MAX_UPLOAD_DIMENSION || DEFAULTS.maxDimension,
            quality: config.UPLOAD_QUALITY || DEFAULTS.quality
        }, options || {});
        if (!file || !file.type || file.type.indexOf('image/') !== 0) return file;
        if (options.compress === false || options.skipTypes.test(file.type)) return file;
        if (typeof document === 'undefined') return file;

        var bitmap = null;
        try {
            bitmap = await loadBitmap(file);
            var width = bitmap.width || bitmap.naturalWidth;
            var height = bitmap.height || bitmap.naturalHeight;
            if (!width || !height) return file;

            var scale = Math.min(1, options.maxDimension / Math.max(width, height));
            if (scale === 1 && file.size <= options.minBytes) return file;

            var targetWidth = Math.max(1, Math.round(width * scale));
            var targetHeight = Math.max(1, Math.round(height * scale));
            var canvas = document.createElement('canvas');
            canvas.width = targetWidth;
            canvas.height = targetHeight;
            var context = canvas.getContext('2d');
            if (!context) return file;
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';
            context.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
            if (bitmap.close) bitmap.close();
            bitmap = null;

            var hasAlpha = file.type === 'image/png' || file.type === 'image/webp' || file.type === 'image/avif';
            var blob = await canvasToBlob(canvas, hasAlpha ? 'image/webp' : 'image/jpeg', options.quality);
            if (!blob) return file;

            // Older browsers silently fall back to PNG for WebP. Keeping the
            // original is safer than flattening a transparent logo.
            if (hasAlpha && blob.type !== 'image/webp') return file;
            if (!hasAlpha && blob.type !== 'image/jpeg') {
                blob = await canvasToBlob(canvas, 'image/jpeg', options.quality);
            }
            if (!blob || blob.size >= file.size) return file;

            var extension = blob.type === 'image/webp' ? '.webp' : '.jpg';
            var name = (file.name || 'image').replace(/\.[^.]+$/, '') + extension;
            try {
                return new File([blob], name, { type: blob.type, lastModified: Date.now() });
            } catch (error) {
                blob.name = name;
                return blob;
            }
        } catch (error) {
            if (global.console && global.console.warn) {
                global.console.warn('Cloudinary compression skipped:', error);
            }
            return file;
        } finally {
            if (bitmap && bitmap.close) bitmap.close();
        }
    }

    async function upload(file, options) {
        options = options || {};
        if (!file) throw new Error('No file selected');

        var isVideo = !!(file.type && file.type.indexOf('video/') === 0);
        var endpoint = options.endpoint || (isVideo ? 'video/upload' : 'image/upload');
        var cloudName = options.cloudName ||
            (global.MT_CONFIG && global.MT_CONFIG.CLOUDINARY && global.MT_CONFIG.CLOUDINARY.CLOUD_NAME) ||
            'dzklt0a5u';
        var preset = options.uploadPreset ||
            (global.MT_CONFIG && global.MT_CONFIG.CLOUDINARY && global.MT_CONFIG.CLOUDINARY.UPLOAD_PRESET) ||
            'Menutech';

        var prepared = file;
        if (!isVideo && options.compress !== false) {
            prepared = await compressImage(file, options);
        }

        var send = async function (payload) {
            var form = new FormData();
            if (payload.name) form.append('file', payload, payload.name);
            else form.append('file', payload);
            form.append('upload_preset', preset);
            if (options.folder) form.append('folder', options.folder);
            if (options.tags) form.append('tags', options.tags);
            if (options.transformation) form.append('transformation', options.transformation);

            var response = await fetch(
                'https://api.cloudinary.com/v1_1/' + cloudName + '/' + endpoint,
                { method: 'POST', body: form }
            );
            if (!response.ok) {
                var detail = '';
                try { detail = await response.text(); } catch (error) { /* ignore */ }
                var uploadError = new Error(
                    'Cloudinary upload failed (' + response.status + ')' + (detail ? ': ' + detail : '')
                );
                uploadError.status = response.status;
                throw uploadError;
            }
            return response.json();
        };

        try {
            return await send(prepared);
        } catch (error) {
            // A preset may reject WebP. Retry once with the untouched file.
            if (prepared !== file && (error.status === 400 || error.status === 415)) {
                return send(file);
            }
            throw error;
        }
    }

    var api = {
        isCloudinaryUrl: isCloudinaryUrl,
        optimizeUrl: optimizeUrl,
        srcSet: srcSet,
        videoPoster: videoPoster,
        compressImage: compressImage,
        upload: upload
    };

    global.MTCloudinary = api;
    global.optimizeCloudinaryUrl = optimizeUrl;
    global.buildCloudinarySrcSet = srcSet;
    global.cloudinaryVideoPoster = videoPoster;
})(typeof window !== 'undefined' ? window : globalThis);
