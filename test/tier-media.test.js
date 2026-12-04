import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderTierMediaInto, resolveTierMedia } from '../src/discover.js';

describe('shop tier media rendering', () => {
  let intersectionCallback;

  beforeEach(() => {
    intersectionCallback = null;
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback) { intersectionCallback = callback; }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads the Banny background file through the IPFS gateways and preserves inline body artwork', async () => {
    const cid = 'QmU9uhxuqnVroHrhkzFWH768r9VEsJHJb7nFEPoLT45zwV';
    const wrapper = '<svg width="400" height="400" viewBox="0 0 400 400" fill="white" xmlns="http://www.w3.org/2000/svg"><style>.o{fill:#050505;}.w{fill:#f9f9f9;}</style><image href="https://bannyverse.infura-ipfs.io/ipfs/' + cid + '" width="400" height="400"/></svg>';
    const artwork = svg => 'data:image/svg+xml;base64,' + btoa(svg);
    const metadata = image => ({ indexedMetadata: { metadata: { image } } });
    const container = document.createElement('div');
    const background = await resolveTierMedia({}, metadata(artwork(wrapper)), 8453);
    renderTierMediaInto(container, background, 'Work Station', 'thumb');
    await vi.waitFor(() => expect(container.querySelector('img').getAttribute('src')).toBe('https://juicebox.center/ipfs/' + cid));
    const body = artwork('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h5v5z"/></svg>');
    renderTierMediaInto(container, await resolveTierMedia({}, metadata(body), 8453), 'Body', 'full');
    expect(container.querySelector('img').getAttribute('src')).toBe(body);
  });

  it('retains the compact placeholder after checkout thumbnail candidates fail', () => {
    const container = document.createElement('div');
    container.innerHTML = '<span class="shop-tier-ph">#2</span>';
    renderTierMediaInto(container, { image: 'data:image/svg+xml;base64,YnJva2Vu' }, 'Blue Team', 'thumb');
    const image = container.querySelector('img');
    image.dispatchEvent(new Event('error'));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.shop-tier-ph').textContent).toBe('#2');
  });

  it.each(['full', 'detail', 'preview'])('retries known artwork without activating its item in %s', async mode => {
    const box = document.createElement('div'), select = vi.fn();
    box.addEventListener('click', select);
    renderTierMediaInto(box, { image: '' }, 'Work Station', mode);
    expect(box.querySelector('button')).toBeNull();
    const url = 'https://art.example/known.svg';
    renderTierMediaInto(box, { image: url }, 'Work Station', mode);
    box.querySelector('img').dispatchEvent(new Event('error'));
    expect(box.textContent).toContain('Image unavailable');
    const button = box.querySelector('button');
    expect(button.textContent).toBe('Retry image');
    button.click();
    expect(box.querySelector('img').getAttribute('src')).toBe(url);
    expect(box.querySelector('button')).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it('provides a named fallback for selected thumbnails and ignores stale image errors', () => {
    const container = document.createElement('div');
    renderTierMediaInto(container, { image: 'data:image/svg+xml;base64,YnJva2Vu' }, 'Blue Team', 'thumb');
    const stale = container.querySelector('img');
    renderTierMediaInto(container, { image: 'data:image/svg+xml;base64,Z29vZA==' }, 'Orange Team', 'thumb');
    const current = container.querySelector('img');
    stale.dispatchEvent(new Event('error'));
    expect(container.querySelector('img')).toBe(current);
    current.dispatchEvent(new Event('error'));
    expect(container.textContent).toBe('Orange Team');
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps the image while an IPFS retry remains, then restores its fallback', async () => {
    const container = document.createElement('div');
    renderTierMediaInto(container, { image: 'ipfs://bafyimage/image.png' }, 'Blue Team', 'thumb');
    const image = container.querySelector('img');
    await vi.waitFor(() => expect(image.getAttribute('src')).toBeTruthy());
    let attempts = 0;
    while (container.querySelector('img') && attempts++ < 10) image.dispatchEvent(new Event('error'));
    expect(attempts).toBeGreaterThan(1);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('Blue Team');
  });

  it('loads visible video previews lazily through eth.sucks and falls back on error', () => {
    const container = document.createElement('div');
    expect(renderTierMediaInto(container, {
      animationUrl: 'ipfs://bafyvideo/movie.mp4', mediaType: 'video/mp4',
    }, 'Mission video', 'full')).toBe(true);

    const video = container.querySelector('video');
    expect(video.preload).toBe('metadata');
    expect(video.controls).toBe(true);
    expect(video.hasAttribute('src')).toBe(false);

    intersectionCallback([{ target: video, isIntersecting: true }]);
    expect(video.getAttribute('src')).toBe('https://bafyvideo.eth.sucks/movie.mp4');
    expect(video.play).toHaveBeenCalledOnce();

    intersectionCallback([{ target: video, isIntersecting: false }]);
    expect(video.pause).toHaveBeenCalledOnce();

    video.dispatchEvent(new Event('error'));
    expect(video.getAttribute('src')).toBe('https://juicebox.center/ipfs/bafyvideo/movie.mp4');
  });

  it('uses a music-note thumbnail without starting an audio request', () => {
    const container = document.createElement('div');
    expect(renderTierMediaInto(container, {
      animationUrl: 'ipfs://bafyaudio/song.mp3', mediaType: 'audio/mpeg',
    }, 'Theme song', 'thumb')).toBe(true);

    const note = container.querySelector('.tier-media-audio-note');
    expect(note).not.toBeNull();
    expect(note.textContent).toBe('♪');
    expect(note.getAttribute('aria-label')).toBe('Theme song: audio');
    expect(container.querySelector('audio')).toBeNull();
  });

  it('does not autoplay when the visitor requests reduced motion', () => {
    matchMedia.mockReturnValue({ matches: true });
    const container = document.createElement('div');
    renderTierMediaInto(container, {
      animationUrl: 'ipfs://bafyvideo/movie.mp4', mediaType: 'video/mp4',
    }, 'Quiet video', 'detail');

    const video = container.querySelector('video');
    expect(video.autoplay).toBe(false);
    expect(video.getAttribute('src')).toBe('https://bafyvideo.eth.sucks/movie.mp4');
    expect(video.play).not.toHaveBeenCalled();
  });

  it('renders audio-only detail media as a note plus a demand-loaded native player', () => {
    const container = document.createElement('div');
    renderTierMediaInto(container, {
      animationUrl: 'ipfs://bafyaudio/song.mp3', mediaType: 'audio/mpeg',
    }, 'Theme song', 'detail');

    expect(container.querySelector('.tier-media-audio-note')).not.toBeNull();
    const audio = container.querySelector('audio');
    expect(audio.controls).toBe(true);
    expect(audio.preload).toBe('none');
    expect(audio.getAttribute('src')).toBe('https://bafyaudio.eth.sucks/song.mp3');
  });
});
