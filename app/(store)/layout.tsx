import { Suspense } from "react";
import { Logo } from "@/components/store/logo";
import { MenuDrawer } from "@/components/store/menu-drawer";
import { MiniCart } from "@/components/store/mini-cart";
import { MobileTabBar } from "@/components/store/mobile-tab-bar";
import { NavigationLoader } from "@/components/store/navigation-loader";
import { SiteFooter } from "@/components/store/site-footer";
import { SiteHeader } from "@/components/store/site-header";
import { getShell } from "@/lib/storefront";

/**
 * Store shell: announcement bar + header (GLB-01/02), menu drawer (GLB-03), mini-cart (GLB-06), footer
 * (GLB-05) and the mobile tab bar (GLB-04). Without a configured CMS/commerce backend it degrades to a
 * minimal shell so legal and privacy pages always work.
 */
export default async function StoreLayout({ children }: LayoutProps<"/">) {
  const shell = await getShell();

  const skip = (
    <a
      href="#main"
      className="sr-only z-[70] bg-black px-4 py-3 text-[12px] font-bold uppercase tracking-[0.1em] text-white focus:not-sr-only focus:fixed focus:left-2 focus:top-2"
    >
      Skip to content
    </a>
  );
  // Page loading: the brand loader between a link click and the next page (fixed, client-only, no CLS/LCP cost).
  const loader = (
    <Suspense fallback={null}>
      <NavigationLoader />
    </Suspense>
  );

  if (!shell) {
    return (
      <>
        {skip}
        <header className="grid h-14 place-items-center border-b border-line bg-white lg:h-16">
          <Logo />
        </header>
        <main id="main">{children}</main>
        <SiteFooter content={null} />
        {loader}
      </>
    );
  }

  return (
    <>
      {skip}
      <SiteHeader announcements={shell.announcements} links={shell.headerLinks} trendingSearches={shell.trendingSearches} />
      <MenuDrawer menu={shell.menu} />
      <MiniCart upsell={shell.upsell} />
      <main id="main">{children}</main>
      <SiteFooter content={shell.footer} />
      {/* usePathname() is runtime data on dynamic-param routes (e.g. /account/orders/[number]); the bar is
          position:fixed, so a null fallback causes no layout shift. */}
      <Suspense fallback={null}>
        <MobileTabBar />
      </Suspense>
      {loader}
    </>
  );
}
