import { Link, useLocation } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES } from '@/i18n';
import {
    Box,
    ChevronsUpDown,
    LayoutDashboard,
    Library,
    Network,
    Moon,
    Sun,
    Monitor,
    LogOut,
    PieChart,
    Notebook,
    Settings,
    Package,
    ShieldCheck,
    Info,
    UserCircle,
    Database,
} from 'lucide-react';
import { useState, useEffect } from 'react';
import { approvalsApi } from '@/lib/api';
import PasswordChangeDialog from '@/components/PasswordChangeDialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    Sidebar,
    SidebarContent,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarRail,
    SidebarFooter,
    useSidebar,
} from '@/components/ui/sidebar';
import { useAuth } from '@/contexts/AuthContext';
import { loadProfileExtras, PROFILE_EXTRAS_UPDATED_EVENT } from '@/lib/profileExtras';

const navigation = [
    { name: 'Dashboard', href: '/', icon: LayoutDashboard, labelKey: 'sidebar.nav.dashboard' },
    { name: 'Products', href: '/products', icon: Box, labelKey: 'sidebar.nav.products' },
    { name: 'Analytics', href: '/analytics', icon: PieChart, labelKey: 'sidebar.nav.analytics' },
    { name: 'Approvals', href: '/approvals', icon: ShieldCheck, labelKey: 'sidebar.nav.approvals' },
    { name: 'Knowledge Base', href: '/knowledge', icon: Library, labelKey: 'sidebar.nav.knowledgeBase' },
    { name: 'Component Library', href: '/component-library', icon: Package, labelKey: 'sidebar.nav.componentLibrary' },
    { name: 'Data Assets', href: '/data-assets', icon: Database, labelKey: 'sidebar.nav.dataAssets' },
];

export default function AppSidebar() {
    const location = useLocation();
    const { state, isMobile, toggleSidebar } = useSidebar();
    const { user, logout, isAdmin, setLocale } = useAuth();
    const { theme, setTheme } = useTheme();
    const { t, i18n } = useTranslation('shell');

    const [logoutOpen, setLogoutOpen] = useState(false);
    const [pendingApprovals, setPendingApprovals] = useState(0);

    useEffect(() => {
        let cancelled = false;
        async function fetchCount() {
            try {
                const res = await approvalsApi.getCount();
                if (!cancelled) setPendingApprovals(res.data.count);
            } catch {
                // silently ignore — badge is non-critical
            }
        }
        fetchCount();
        const interval = setInterval(fetchCount, 60_000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, []);

    const cycleTheme = () => {
        if (theme === 'light') setTheme('dark');
        else if (theme === 'dark') setTheme('system');
        else setTheme('light');
    };

    const themeIcon = theme === 'light' ? <Sun className="h-4 w-4" /> : theme === 'dark' ? <Moon className="h-4 w-4" /> : <Monitor className="h-4 w-4" />;
    const themeLabel = theme === 'light' ? t('sidebar.themeToggle.light') : theme === 'dark' ? t('sidebar.themeToggle.dark') : t('sidebar.themeToggle.system');
    const themeTooltip = theme === 'light' ? t('sidebar.themeToggle.switchToDark') : theme === 'dark' ? t('sidebar.themeToggle.switchToSystem') : t('sidebar.themeToggle.switchToLight');

    const isCollapsed = state === 'collapsed';

    const [photoDataUrl, setPhotoDataUrl] = useState('');
    useEffect(() => {
        if (!user?.email) {
            setPhotoDataUrl('');
            return;
        }
        setPhotoDataUrl(loadProfileExtras(user.email).photoDataUrl);
        const onUpdated = (e: Event) => {
            const detail = (e as CustomEvent<{ email: string }>).detail;
            if (detail?.email === user.email) {
                setPhotoDataUrl(loadProfileExtras(user.email).photoDataUrl);
            }
        };
        window.addEventListener(PROFILE_EXTRAS_UPDATED_EVENT, onUpdated);
        return () => window.removeEventListener(PROFILE_EXTRAS_UPDATED_EVENT, onUpdated);
    }, [user?.email]);

    const displayName = user?.full_name || user?.username || '';
    const initials = displayName
        .split(' ')
        .map((w: string) => w[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();

    const navButtonClass =
        'group relative rounded-lg text-sidebar-foreground/80 transition-colors hover:text-sidebar-accent-foreground data-[active=true]:text-sidebar-accent-foreground';

    return (
        <Sidebar collapsible="icon">

            {/* ── Logo — IS the collapse toggle (click it to retract/expand), like the
                 reference platform's sidebar-header, instead of a separate chevron
                 button or a trigger in the top navbar. Home is still reachable via
                 the "Dashboard" nav item just below. ───────────────────────────── */}
            <SidebarHeader className="border-b border-sidebar-border group-data-[collapsible=icon]:pl-0 px-3 py-3 min-h-[64px] justify-center">
                <button
                    type="button"
                    onClick={toggleSidebar}
                    title={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
                    aria-label={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
                    className={`flex items-center min-w-0 rounded-lg transition-all hover:bg-sidebar-accent -m-1 p-1 w-[calc(100%+0.5rem)] ${isCollapsed ? 'justify-center' : 'gap-2.5'}`}
                >
                    <div className={`flex items-center justify-center shrink-0 rounded-lg bg-primary text-primary-foreground transition-all duration-200 ${isCollapsed ? 'h-8 w-8' : 'h-7 w-7'}`}>
                        <Network className="h-4 w-4" />
                    </div>
                    {!isCollapsed && (
                        <div className="flex flex-col items-start gap-0 min-w-0 truncate">
                            <span className="font-serif font-bold text-base text-sidebar-foreground leading-tight truncate w-full">
                                SalvaThreat
                            </span>
                            <span className="text-[11px] text-sidebar-foreground/50 font-medium leading-tight truncate w-full">
                                {t('sidebar.brand.tagline')}
                            </span>
                        </div>
                    )}
                </button>
            </SidebarHeader>

            {/* ── Main Navigation ──────────────────────────────────────── */}
            <SidebarContent className="py-4 group-data-[collapsible=icon]:pl-0 px-2">
                <SidebarGroup>
                    {!isCollapsed && (
                        <SidebarGroupLabel className="px-2 text-[10px] font-bold text-sidebar-foreground/40 tracking-widest mb-1">
                            {t('sidebar.navGroupLabel')}
                        </SidebarGroupLabel>
                    )}
                    <SidebarGroupContent>
                        <SidebarMenu className="space-y-0.5">
                            {navigation.map((item) => {
                                const isActive =
                                    location.pathname === item.href ||
                                    (item.href === '/products' &&
                                        location.pathname.startsWith('/products'));
                                const showBadge = item.href === '/approvals' && pendingApprovals > 0;
                                const label = t(item.labelKey);
                                return (
                                    <SidebarMenuItem key={item.name}>
                                        <SidebarMenuButton
                                            asChild
                                            isActive={isActive}
                                            className={navButtonClass}
                                            tooltip={label}
                                        >
                                            <Link to={item.href} className={`flex items-center ${isCollapsed ? 'justify-center' : ''}`}>
                                                <div className="relative shrink-0">
                                                    <item.icon className="h-4 w-4" />
                                                    {showBadge && isCollapsed && (
                                                        <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-500 text-[9px] font-bold text-white leading-none">
                                                            {pendingApprovals > 9 ? '9+' : pendingApprovals}
                                                        </span>
                                                    )}
                                                </div>
                                                {!isCollapsed && (
                                                    <span className="ml-2.5 text-sm flex-1">{label}</span>
                                                )}
                                                {!isCollapsed && showBadge && (
                                                    <span className="ml-auto inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-amber-500 text-white text-[11px] font-bold leading-none">
                                                        {pendingApprovals > 99 ? '99+' : pendingApprovals}
                                                    </span>
                                                )}
                                            </Link>
                                        </SidebarMenuButton>
                                    </SidebarMenuItem>
                                );
                            })}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>

                {/* Admin section */}
                {isAdmin && (
                    <SidebarGroup className="mt-4">
                        {!isCollapsed && (
                            <SidebarGroupLabel className="px-2 text-[10px] font-bold text-sidebar-foreground/40 tracking-widest mb-1">
                                {t('sidebar.adminGroupLabel')}
                            </SidebarGroupLabel>
                        )}
                        <SidebarGroupContent>
                            <SidebarMenu className="space-y-0.5">
                                <SidebarMenuItem>
                                    <SidebarMenuButton
                                        asChild
                                        isActive={location.pathname === '/settings'}
                                        className={navButtonClass}
                                        tooltip={t('sidebar.nav.settings')}
                                    >
                                        <Link to="/settings" className={`flex items-center ${isCollapsed ? 'justify-center' : ''}`}>
                                            <Settings className="shrink-0 h-4 w-4" />
                                            {!isCollapsed && <span className="ml-2.5 text-sm">{t('sidebar.nav.settings')}</span>}
                                        </Link>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            </SidebarMenu>
                        </SidebarGroupContent>
                    </SidebarGroup>
                )}

                {/* Changelog + About above footer */}
                <SidebarGroup className="mt-auto">
                    <SidebarGroupContent>
                        <SidebarMenu className="space-y-0.5">
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    asChild
                                    isActive={location.pathname === '/changelog'}
                                    className={navButtonClass}
                                    tooltip={t('sidebar.nav.changelog')}
                                >
                                    <Link to="/changelog" className={`flex items-center ${isCollapsed ? 'justify-center' : ''}`}>
                                        <Notebook className="shrink-0 h-4 w-4" />
                                        {!isCollapsed && <span className="ml-2.5 text-sm">{t('sidebar.nav.changelog')}</span>}
                                    </Link>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    asChild
                                    isActive={location.pathname === '/about'}
                                    className={navButtonClass}
                                    tooltip={t('sidebar.nav.about')}
                                >
                                    <Link to="/about" className={`flex items-center ${isCollapsed ? 'justify-center' : ''}`}>
                                        <Info className="shrink-0 h-4 w-4" />
                                        {!isCollapsed && <span className="ml-2.5 text-sm">{t('sidebar.nav.about')}</span>}
                                    </Link>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
            </SidebarContent>

            {/* ── Footer ───────────────────────────────────────────────── */}
            <SidebarFooter className="border-t border-sidebar-border group-data-[collapsible=icon]:pl-2 p-2">
                <SidebarMenu className="space-y-0.5">
                    {user && (
                        <SidebarMenuItem>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <SidebarMenuButton
                                        size="lg"
                                        className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                                        tooltip={isCollapsed ? (displayName || user.email) : undefined}
                                    >
                                        <Avatar size="default" className="border border-primary/25 shadow-sm rounded-lg">
                                            {photoDataUrl && <AvatarImage src={photoDataUrl} alt="" />}
                                            <AvatarFallback className="bg-primary/15 text-primary text-xs font-bold rounded-lg">
                                                {initials || '?'}
                                            </AvatarFallback>
                                        </Avatar>
                                        {!isCollapsed && (
                                            <>
                                                <div className="grid flex-1 text-left text-sm leading-tight">
                                                    <span className="truncate font-medium text-sidebar-foreground">{displayName}</span>
                                                    <span className="truncate text-xs text-sidebar-foreground/60">{user.email}</span>
                                                </div>
                                                <ChevronsUpDown className="ml-auto h-4 w-4" />
                                            </>
                                        )}
                                    </SidebarMenuButton>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent
                                    className="min-w-56 rounded-lg"
                                    side={isMobile ? 'bottom' : 'right'}
                                    align="end"
                                    sideOffset={4}
                                >
                                    <DropdownMenuLabel className="p-0 font-normal">
                                        <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                                            <Avatar size="default" className="border border-primary/25 shadow-sm rounded-lg">
                                                {photoDataUrl && <AvatarImage src={photoDataUrl} alt="" />}
                                                <AvatarFallback className="bg-primary/15 text-primary text-xs font-bold rounded-lg">
                                                    {initials || '?'}
                                                </AvatarFallback>
                                            </Avatar>
                                            <div className="grid flex-1 text-left text-sm leading-tight">
                                                <span className="truncate font-medium">{displayName}</span>
                                                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                                            </div>
                                        </div>
                                    </DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild>
                                        <Link to="/profile">
                                            <UserCircle className="h-4 w-4" />
                                            {t('sidebar.myProfile')}
                                        </Link>
                                    </DropdownMenuItem>
                                    <PasswordChangeDialog
                                        trigger={(
                                            <DropdownMenuItem onSelect={(e) => e.preventDefault()}>
                                                {t('sidebar.changePassword')}
                                            </DropdownMenuItem>
                                        )}
                                    />
                                    <DropdownMenuItem onClick={cycleTheme} title={themeTooltip}>
                                        {themeIcon}
                                        {themeLabel}
                                    </DropdownMenuItem>
                                    <DropdownMenuSub>
                                        <DropdownMenuSubTrigger>
                                            <span>{t('common:language.label')}</span>
                                        </DropdownMenuSubTrigger>
                                        <DropdownMenuSubContent>
                                            <DropdownMenuRadioGroup
                                                value={i18n.language}
                                                onValueChange={(value) => setLocale(value)}
                                            >
                                                {SUPPORTED_LANGUAGES.map((lang) => (
                                                    <DropdownMenuRadioItem key={lang.code} value={lang.code}>
                                                        {lang.label}
                                                    </DropdownMenuRadioItem>
                                                ))}
                                            </DropdownMenuRadioGroup>
                                        </DropdownMenuSubContent>
                                    </DropdownMenuSub>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="destructive"
                                        onClick={() => setLogoutOpen(true)}
                                    >
                                        <LogOut className="h-4 w-4" />
                                        {t('sidebar.logOut')}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </SidebarMenuItem>
                    )}
                </SidebarMenu>
            </SidebarFooter>

            <SidebarRail />

            <AlertDialog open={logoutOpen} onOpenChange={setLogoutOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('sidebar.logoutDialog.title')}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t('sidebar.logoutDialog.description')}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={logout} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                            {t('sidebar.logoutDialog.confirm')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </Sidebar>
    );
}

