import React from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { auth } from '../firebase';
import { LogOut, User, LayoutDashboard, Calendar, Users, Settings, Menu, X, Download, Eye, FileText, Archive, ArrowLeftRight } from 'lucide-react';
import { Logo } from './Logo';
import { usePWA } from '../hooks/usePWA';
import { checkAndRunTrimming } from '../utils/trimming';
import { DeveloperFooter } from './DeveloperFooter';
import { getObserverTypeDisplayLabel } from '../utils/observerRanks';

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { profile, isAdmin, isSuperAdmin, isDean, isViceDean } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [isMenuOpen, setIsMenuOpen] = React.useState(false);
  const { canInstall, installApp } = usePWA();

  React.useEffect(() => {
    checkAndRunTrimming();
  }, [location.pathname]);

  // Lock background page scroll while mobile drawer is open
  React.useEffect(() => {
    if (!isMenuOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isMenuOpen]);

  // Close drawer automatically on route change
  React.useEffect(() => {
    setIsMenuOpen(false);
  }, [location.pathname]);

  const handleLogout = async () => {
    await auth.signOut();
    navigate('/');
  };

  const isExamOfficer = profile?.role === 'exam_officer';

  const navItems = isAdmin
    ? [
        { name: 'لوحة التحكم', path: '/admin', icon: LayoutDashboard },
        { name: 'البرنامج الامتحاني', path: '/admin/slots', icon: Calendar },
        { name: 'كشوفات التفقد اليدوي', path: '/admin/attendance-sheets', icon: FileText },
        { name: 'المراقبين', path: '/admin/students', icon: Users },
        { name: 'الأرشيف', path: '/admin/archives', icon: Archive },
        { name: 'المعاينة الذكية', path: '/admin/preview', icon: Eye },
        { name: 'الإعدادات', path: '/admin/settings', icon: Settings },
      ]
    : isExamOfficer
    ? [
        { name: 'لوحة التحكم', path: '/officer', icon: LayoutDashboard },
      ]
    : profile?.status !== 'active'
    ? [
        { name: 'لوحة التحكم', path: '/dashboard', icon: LayoutDashboard },
        { name: 'الملف الشخصي', path: '/profile', icon: User },
      ]
    : [
        { name: 'لوحة التحكم', path: '/dashboard', icon: LayoutDashboard },
        { name: 'حجز فترة', path: '/book', icon: Calendar },
        { name: 'الملف الشخصي', path: '/profile', icon: User },
      ];

  return (
    <div className="min-h-[100dvh] flex flex-col md:flex-row bg-slate-50">
      {/* Mobile Header */}
      <header
        className="md:hidden bg-white border-b border-slate-200 px-4 pb-3 flex justify-between items-center sticky top-0 z-50 shadow-sm"
        style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
      >
        <Logo className="w-8 h-8" />
        <button
          onClick={() => setIsMenuOpen(!isMenuOpen)}
          className="p-2 -ml-2 rounded-xl text-slate-700 hover:bg-slate-100 active:bg-slate-200 transition-colors"
          aria-label={isMenuOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
        >
          {isMenuOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </header>

      {/* Sidebar / RTL Mobile Slide-out Drawer */}
      <aside
        className={`
          fixed right-0 top-0 bottom-0 h-[100dvh] z-50 md:sticky md:top-0 md:z-0 md:h-[100dvh]
          bg-white border-l border-slate-200 w-72 max-w-[85vw] md:w-64 flex-shrink-0 flex flex-col
          overflow-y-auto overscroll-contain shadow-2xl md:shadow-none
          transition-transform duration-300 ease-in-out
          ${isMenuOpen ? 'translate-x-0' : 'translate-x-full md:translate-x-0'}
        `}
        style={{
          paddingTop: 'env(safe-area-inset-top, 0px)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        }}
      >
        {/* Mobile Drawer Header */}
        <div className="md:hidden flex items-center justify-between px-4 py-3 border-b border-slate-100">
          <Logo className="w-8 h-8" />
          <button
            onClick={() => setIsMenuOpen(false)}
            className="p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition-colors"
            aria-label="إغلاق القائمة"
          >
            <X size={22} />
          </button>
        </div>

        <div className="p-6 hidden md:block">
          <Logo className="w-10 h-10" />
        </div>

        <nav className="flex-1 px-4 space-y-1 mt-4 md:mt-0">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.path;
            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={() => setIsMenuOpen(false)}
                className={`
                  flex items-center gap-3 px-4 py-3 rounded-xl transition-colors text-sm font-medium
                  ${isActive
                    ? 'bg-indigo-50 text-indigo-600 font-bold'
                    : 'text-slate-600 hover:bg-slate-50'}
                `}
              >
                <Icon size={20} className="shrink-0" />
                <span className="break-words">{item.name}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 mt-auto">
          {canInstall && (
            <button
              onClick={installApp}
              className="w-full flex items-center gap-3 px-4 py-3 mb-2 text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-xl transition-colors font-bold text-sm"
            >
              <Download size={20} className="shrink-0" />
              <span>تنزيل التطبيق</span>
            </button>
          )}
          <div className="flex items-center gap-3 px-3 py-3 mb-2">
            <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 text-xl font-bold overflow-hidden shrink-0">
              {profile?.avatar_emoji || profile?.name?.charAt(0) || 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-slate-900 break-words leading-snug">{profile?.name}</p>
              <div className="mt-1">
                {isSuperAdmin ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-600 text-white">
                    سوبر أدمن
                  </span>
                ) : isDean ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900 text-white">
                    العميد
                  </span>
                ) : isViceDean ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200">
                    نائب العميد للشؤون الإدارية
                  </span>
                ) : isAdmin ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-700 ring-1 ring-inset ring-indigo-200">
                    مشرف المراقبين
                  </span>
                ) : isExamOfficer ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-700 ring-1 ring-inset ring-purple-200">
                    موظف امتحانات
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 ring-1 ring-inset ring-emerald-200">
                    {getObserverTypeDisplayLabel(profile?.observer_type)}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 py-3 text-red-600 hover:bg-red-50 rounded-xl transition-colors font-medium text-sm"
          >
            <LogOut size={20} className="shrink-0" />
            <span>تسجيل الخروج</span>
          </button>

          <DeveloperFooter className="mt-4 pt-4 border-t" />
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 w-full max-w-full p-4 md:p-8 pb-8">
        <div className="max-w-6xl mx-auto w-full">
          {children}
        </div>
      </main>

      {/* Overlay for mobile menu */}
      {isMenuOpen && (
        <div
          className="fixed inset-0 bg-black/30 backdrop-blur-[1px] z-40 md:hidden"
          onClick={() => setIsMenuOpen(false)}
          aria-hidden="true"
        />
      )}
    </div>
  );
};
