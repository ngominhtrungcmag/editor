import type { JSX } from 'solid-js'

import type { VideoStyle } from './video-skills'

// shortcut: drawn stand-ins, replace with a rendered frame per style once those exist.
const FRAMES: Record<VideoStyle, () => JSX.Element> = {
  cinematic: () => (
    <>
      <rect width="160" height="90" fill="#101a26" />
      <circle cx="112" cy="38" r="20" fill="#f0a35e" />
      <path d="M0 66 48 44l34 18 30-12 48 22v18H0z" fill="#243b53" />
      <path d="M0 0h160v9H0zM0 81h160v9H0z" fill="#000" />
    </>
  ),
  editorial: () => (
    <>
      <rect width="160" height="90" fill="#f1ede4" />
      <path d="M14 16h74v13H14zM14 34h52v13H14z" fill="#1b1b1b" />
      <path d="M14 60h44v3H14zM14 67h36v3H14z" fill="#8b867b" />
      <path d="M104 0h56v90h-56z" fill="#c8452f" />
    </>
  ),
  collage: () => (
    <>
      <rect width="160" height="90" fill="#e6d8b8" />
      <rect x="16" y="14" width="58" height="44" fill="#2f6f73" transform="rotate(-6 45 36)" />
      <rect x="62" y="30" width="56" height="44" fill="#fff" transform="rotate(5 90 52)" />
      <circle cx="92" cy="50" r="14" fill="#d9603b" />
      <rect x="108" y="12" width="36" height="16" fill="#f2c14e" transform="rotate(8 126 20)" />
    </>
  ),
  '3d-brand': () => (
    <>
      <rect width="160" height="90" fill="#22264a" />
      <path d="m80 16 32 17-32 17-32-17z" fill="#a9b5ff" />
      <path d="M48 33v26l32 17V50z" fill="#6674e6" />
      <path d="M112 33v26L80 76V50z" fill="#414db4" />
    </>
  ),
  minimal: () => (
    <>
      <rect width="160" height="90" fill="#fafafa" />
      <circle cx="80" cy="40" r="9" fill="#1d1d1f" />
      <rect x="62" y="60" width="36" height="3" fill="#9a9a9f" />
    </>
  ),
  documentary: () => (
    <>
      <rect width="160" height="90" fill="#4b5a4c" />
      <circle cx="56" cy="38" r="15" fill="#d8b592" />
      <path d="M28 90c0-24 12-34 28-34s28 10 28 34z" fill="#2c362d" />
      <rect x="24" y="72" width="112" height="9" fill="#000" opacity=".7" />
      <rect x="36" y="75" width="88" height="3" fill="#fff" />
    </>
  ),
}

export function VideoStyleThumb(props: { style: VideoStyle }) {
  return (
    <svg viewBox="0 0 160 90" class="block aspect-video w-full rounded" aria-hidden="true">
      {FRAMES[props.style]()}
    </svg>
  )
}
