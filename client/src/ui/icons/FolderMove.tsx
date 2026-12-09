import type { IconProps } from './index'

export function FolderMove({ size = 16 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 5H4a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1z" />
      <path d="M10 14h6" />
      <path d="M13 11l3 3-3 3" />
    </svg>
  )
}
