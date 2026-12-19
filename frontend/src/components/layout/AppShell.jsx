import { useCallback, useEffect, useRef, useState } from 'react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { useAuth } from '../../hooks/useAuth';

/**
 * Responsive application shell: persistent sidebar on desktop,
 * off-canvas drawer on smaller screens, sticky top command bar.
 */
export const AppShell = ({
  activeSection = 'terminal',
  onNavigate,
  children,
}) => {
  const { sessionNotice } = useAuth();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuTriggerRef = useRef(null);

  const handleOpenMenu = useCallback(() => setIsMenuOpen(true), []);
  const handleCloseMenu = useCallback(() => setIsMenuOpen(false), []);

  // Close the mobile drawer if the viewport crosses into the desktop layout.
  useEffect(() => {
    const desktopQuery = window.matchMedia('(min-width: 1024px)');
    const handleBreakpointChange = (event) => {
      if (event.matches) handleCloseMenu();
    };

    desktopQuery.addEventListener('change', handleBreakpointChange);
    return () =>
      desktopQuery.removeEventListener('change', handleBreakpointChange);
  }, [handleCloseMenu]);

  return (
    <div className="flex min-h-screen w-full bg-canvas text-ink">
      <Sidebar
        open={isMenuOpen}
        onClose={handleCloseMenu}
        activeSection={activeSection}
        onNavigate={onNavigate}
        menuTriggerRef={menuTriggerRef}
      />

      {/* Keep the mobile drawer outside this wrapper so only background UI is inert. */}
      <div
        className="flex min-w-0 flex-1 flex-col"
        inert={isMenuOpen ? true : undefined}
      >
        <Topbar
          ref={menuTriggerRef}
          activeSection={activeSection}
          onOpenMenu={handleOpenMenu}
          isMenuOpen={isMenuOpen}
        />
        {sessionNotice && (
          <div className="mx-4 mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200 sm:mx-6 lg:mx-8" role="alert" aria-live="assertive">
            {sessionNotice}
          </div>
        )}
        <main className="flex-1">
          <div className="mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};
