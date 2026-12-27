import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Bug,
  Building2,
  Check as CheckIcon,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  Copy,
  FileSearch,
  FileText,
  Globe2,
  Plus,
  Inbox,
  Languages,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  LoaderCircle,
  LogOut,
  Menu,
  MessageSquare,
  Monitor,
  MonitorSmartphone,
  Moon,
  PanelLeft,
  SlidersHorizontal,
  Plug,
  Home,
  Layers,
  List,
  LayoutGrid,
  Pause,
  Play,
  RefreshCw,
  Search,
  SearchCheck,
  Bookmark,
  ChartNoAxesCombined,
  Compass,
  Download,
  Link2,
  ExternalLink,
  Bot,
  BookMarked,
  Target,
  Users,
  Trash2,
  Filter,
  PenLine,
  History,
  Info,
  FileChartColumn,
  Mail,
  Wallet,
  Eye,
  Activity,
  FolderOpen,
  Settings,
  ShieldCheck,
  Sun,
  TriangleAlert,
  Unplug,
  UserRound,
  X,
  Smartphone,
  ArrowLeftRight,
  Tag,
  EyeOff,
  MapPin,
  Pin,
  Ellipsis,
  Bell,
  Star,
} from 'lucide-react'

const icons = {
  down: ArrowDown,
  up: ArrowUp,
  sort: ArrowUpDown,
  left: ArrowLeft,
  right: ArrowRight,
  help: CircleHelp,
  guide: BookOpen,
  org: Building2,
  check: CheckIcon,
  expand: ChevronDown,
  next: ChevronRight,
  switch: ChevronsUpDown,
  error: CircleAlert,
  done: CircleCheck,
  audit: ClipboardCheck,
  clock: Clock3,
  copy: Copy,
  pages: FileText,
  document: FileSearch,
  globe: Globe2,
  plus: Plus,
  jobs: Inbox,
  language: Languages,
  dashboard: LayoutDashboard,
  support: LifeBuoy,
  list: ListChecks,
  loading: LoaderCircle,
  logout: LogOut,
  menu: Menu,
  report: MessageSquare,
  monitor: Monitor,
  devices: MonitorSmartphone,
  moon: Moon,
  panel: PanelLeft,
  sliders: SlidersHorizontal,
  plug: Plug,
  home: Home,
  layers: Layers,
  rows: List,
  grid: LayoutGrid,
  pause: Pause,
  play: Play,
  refresh: RefreshCw,
  search: Search,
  checked: SearchCheck,
  settings: Settings,
  shield: ShieldCheck,
  sun: Sun,
  warning: TriangleAlert,
  offline: Unplug,
  user: UserRound,
  close: X,
  bookmark: Bookmark,
  trend: ChartNoAxesCombined,
  tools: Compass,
  download: Download,
  link: Link2,
  external: ExternalLink,
  bot: Bot,
  book: BookMarked,
  target: Target,
  team: Users,
  trash: Trash2,
  filter: Filter,
  edit: PenLine,
  history: History,
  info: Info,
  chart: FileChartColumn,
  mail: Mail,
  wallet: Wallet,
  eye: Eye,
  activity: Activity,
  folder: FolderOpen,
  phone: Smartphone,
  compare: ArrowLeftRight,
  tag: Tag,
  star: Star,
  unwatch: EyeOff,
  place: MapPin,
  pin: Pin,
  more: Ellipsis,
  bell: Bell,
  bug: Bug,
}
export type SymbolName = keyof typeof icons
export type Tone = 'neutral' | 'teal' | 'blue' | 'amber' | 'red' | 'purple'
export function Icon({ name }: { name: SymbolName }) {
  const Glyph = icons[name]
  return (
    <Glyph
      aria-hidden="true"
      size={17}
      strokeWidth={1.75}
      className={name === 'loading' ? 'spin' : undefined}
    />
  )
}
type ActionProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: SymbolName | undefined
  variant?: 'primary' | 'plain' | 'ghost' | 'link' | 'row'
  active?: boolean
  // A destination makes it a real link with the same look: middle click, a modified
  // click and "open in new tab" use the address, a plain click runs onClick. Without onClick
  // it leaves for the address like any link.
  href?: string | undefined
}
export function Button({
  icon,
  children,
  variant = 'plain',
  className = '',
  active = false,
  href,
  ...props
}: ActionProps) {
  if (href !== undefined && !props.disabled) {
    const { onClick, ...rest } = props
    const follow = onClick as ((event: MouseEvent<HTMLElement>) => void) | undefined
    return (
      <a
        href={href}
        className={['btn', variant, className, active ? 'active' : ''].join(' ')}
        aria-current={active ? 'page' : undefined}
        {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)}
        onClick={(event) => {
          if (!follow) return
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return
          event.preventDefault()
          follow(event)
        }}
      >
        {icon && <Icon name={icon} />}
        {children}
      </a>
    )
  }
  return (
    <button
      type="button"
      className={['btn', variant, className, active ? 'active' : ''].join(' ')}
      {...props}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  )
}
