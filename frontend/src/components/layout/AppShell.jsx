import { useState } from 'react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

/**
 * Responsive application shell: persistent sidebar on desktop,
 * off-canvas drawer on smaller screens, sticky top command bar.
 */
export const AppShell = ({
  activeSection = 'terminal',
  onNavigate,
  children,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  return (
    <div className="flex min-h-screen w-full bg-canvas text-ink">
      <Sidebar
        open={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        activeSection={activeSection}
        onNavigate={onNavigate}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          activeSection={activeSection}
          onOpenMenu={() => setIsMenuOpen(true)}
        />
        <main className="flex-1">
          <div className="mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};
