import React from "react";
import ReactDOM from "react-dom/client";
import { flushSync } from "react-dom";
import { PopupModal } from "../components/Modal.ts";
import SettingsPanel from "../components/ReactComponents/SettingsPanel/index.tsx";

const MODAL_ID = "settingsPanel";

export function openSettingsPanel() {
  const container = document.createElement("div");
  container.className = "sl-sp-page";
  const root = ReactDOM.createRoot(container);
  // Render synchronously so the modal never opens on an empty frame.
  flushSync(() => root.render(React.createElement(SettingsPanel)));

  // The panel draws its own title and close button (see .slmodal-settingsPanel
  // in settings-panel.css); the title here only names the dialog.
  PopupModal.display({
    title: "Settings",
    content: container,
    isLarge: true,
    modalId: MODAL_ID,
    onClose: () => root.unmount(),
  });
}

let activeSettingsMenuCleanup: (() => void) | null = null;

export function unregisterSettingsMenu() {
  activeSettingsMenuCleanup?.();
  activeSettingsMenuCleanup = null;
}

export function registerSettingsMenu(icon: string): () => void {
  if (activeSettingsMenuCleanup) return activeSettingsMenuCleanup;
  const name = "Spicy Lyrics Settings";
  const itemId = "SpicyLyricsSettingsMenuItem";
  const profileSelector = '[data-testid="user-widget-link"]';
  // The menu is ul > li[role=presentation] > button[role=menuitem], or, under Spotify's
  // "Context Menu 2.0" experiment (seen on 1.3.12), div[role=menu] whose rows are the menuitems.
  const menuSelector = '#context-menu [role="menu"]';
  const rowSelector = ':scope > li[role="presentation"], :scope > [role^="menuitem"]';
  const itemOf = (row: Element) =>
    row.matches('[role^="menuitem"]') ? row : row.querySelector('[role="menuitem"]');

  // From Spotify 1.3.5 the profile menu is a React Aria collection, and Spicetify's
  // Menu.Item throws inside it ("cannot be rendered outside a collection"), which
  // takes the whole menu down. There the entry is only injected into the DOM below;
  // Menu.Item is kept as the fallback if that injection fails.
  let menuItemRegistered = false;
  let menuItemInstance: Spicetify.Menu.Item | null = null;
  const registerMenuItem = () => {
    if (menuItemRegistered) return;
    menuItemRegistered = true;
    menuItemInstance = new Spicetify.Menu.Item(name, false, openSettingsPanel, icon);
    menuItemInstance.register();
  };
  const [major = 0, minor = 0, patch = 0] = Spicetify.Platform.version
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const domOnly = major > 1 || (major === 1 && (minor > 3 || (minor === 3 && patch >= 5)));
  if (!domOnly) registerMenuItem();

  const syncMenu = () => {
    try {
      injectMenuRow();
    } catch (error) {
      if (!domOnly || menuItemRegistered) throw error;
      registerMenuItem();
    }
  };

  const injectMenuRow = () => {
    const profile = document.querySelector<HTMLButtonElement>(profileSelector);
    const owned = document.getElementById(itemId);
    const menu = document.querySelector<HTMLUListElement>(menuSelector);
    if (profile?.getAttribute("aria-expanded") !== "true" || !menu) {
      owned?.remove();
      return;
    }

    const rows = [...menu.querySelectorAll<HTMLElement>(rowSelector)];
    if (rows.some((row) => row.id !== itemId && row.textContent?.trim() === name)) {
      owned?.remove();
      return;
    }
    if (owned?.parentElement === menu) return;
    owned?.remove();

    const template = rows.find(
      (row) =>
        itemOf(row)?.getAttribute("role") === "menuitem" &&
        !itemOf(row)?.hasAttribute("aria-haspopup")
    );
    const nativeButton = template && itemOf(template);
    if (!template || !nativeButton) {
      // Rows rendered but none to copy from: let Spicetify render the entry instead.
      // (No rows yet just means the menu is still mounting.)
      if (domOnly && rows.length > 0) registerMenuItem();
      return;
    }

    const graphic = document.importNode(
      new DOMParser().parseFromString(icon, "image/svg+xml").documentElement,
      true
    );
    graphic.setAttribute("aria-hidden", "true");
    let row: HTMLElement;
    let button: HTMLElement;
    if (template === nativeButton) {
      // Encore row: copy the slot wrappers and label classes so it lines up with the native rows.
      row = button = document.createElement("div");
      for (const attr of ["class", "data-encore-id", "data-row-size", "role"]) {
        const value = template.getAttribute(attr);
        if (value !== null) row.setAttribute(attr, value);
      }
      const iconRow = rows.find((candidate) => candidate.firstElementChild?.querySelector("svg"));
      const iconSlot = document.createElement("div");
      iconSlot.className = (iconRow ?? template).firstElementChild?.className ?? "";
      iconSlot.append(graphic);
      const textSlot = document.createElement("div");
      textSlot.className = template.children[1]?.className ?? "";
      const label = document.createElement("span");
      const nativeLabel = template.querySelector("span");
      label.className = nativeLabel?.className ?? "encore-text-body-small ellipsis-one-line";
      label.dataset.encoreId = "text";
      label.dir = "auto";
      label.textContent = name;
      textSlot.append(label);
      row.append(iconSlot, textSlot);
    } else {
      row = document.createElement("li");
      row.className = template.className;
      row.setAttribute("role", "presentation");
      button = document.createElement("button");
      (button as HTMLButtonElement).type = "button";
      button.className = nativeButton.className;
      button.setAttribute("role", "menuitem");
      const label = document.createElement("span");
      label.className = "encore-text-body-small ellipsis-one-line";
      label.dir = "auto";
      label.style.flex = "1";
      label.textContent = name;
      button.append(graphic, label);
      row.append(button);
    }
    row.id = itemId;
    button.tabIndex = -1;
    // React Aria keeps the last native row [data-focused] (lit) while ours is hovered; dim it meanwhile.
    button.addEventListener("pointerenter", () => menu.classList.add("SpicyLyricsMenuHover"));
    button.addEventListener("pointerleave", () => menu.classList.remove("SpicyLyricsMenuHover"));
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      menu.classList.remove("SpicyLyricsMenuHover");
      openSettingsPanel();
      if (profile.getAttribute("aria-expanded") === "true") profile.click();
    });
    const firstNativeRow = rows.find((candidate) => itemOf(candidate)?.matches("a[href]"));
    if (firstNativeRow) firstNativeRow.before(row);
    else menu.prepend(row);
  };

  // Watch body direct children for tippy/menu portals (including wrapper containers)
  // and keep an aria-expanded observer on the profile button in case Tippy reuses a portal.
  const portalObservers = new Map<Element, MutationObserver>();
  let profileObserver: MutationObserver | null = null;
  let observedProfile: Element | null = null;

  const isMenuPortal = (node: Node): node is Element =>
    node.nodeType === 1 &&
    ((node as Element).hasAttribute("data-tippy-root") ||
      (node as Element).id === "context-menu" ||
      Boolean((node as Element).querySelector("[data-tippy-root], #context-menu")));

  const syncProfileObserver = () => {
    const profile = document.querySelector(profileSelector);
    if (profile === observedProfile) return;
    profileObserver?.disconnect();
    profileObserver = null;
    observedProfile = profile;
    if (!profile) return;
    profileObserver = new MutationObserver(() => syncMenu());
    profileObserver.observe(profile, { attributes: true, attributeFilter: ["aria-expanded"] });
  };

  const detachPortalObserver = (portal: Element) => {
    const observer = portalObservers.get(portal);
    if (!observer) return;
    observer.disconnect();
    portalObservers.delete(portal);
  };

  const attachPortalObserver = (portal: Element) => {
    if (portalObservers.has(portal)) return;
    const observer = new MutationObserver(() => {
      if (!portal.isConnected) {
        detachPortalObserver(portal);
        syncMenu();
        return;
      }
      if (portal.id === "context-menu" || portal.querySelector("#context-menu")) {
        syncProfileObserver();
        syncMenu();
      }
    });
    observer.observe(portal, { childList: true, subtree: true });
    portalObservers.set(portal, observer);
    if (portal.id === "context-menu" || portal.querySelector("#context-menu")) {
      syncProfileObserver();
      syncMenu();
    }
  };

  const bodyObserver = new MutationObserver((records) => {
    let touchedMenu = false;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      for (let j = 0; j < record.removedNodes.length; j++) {
        const node = record.removedNodes[j];
        if (node.nodeType === 1 && portalObservers.has(node as Element)) {
          detachPortalObserver(node as Element);
          touchedMenu = true;
        }
      }
      for (let j = 0; j < record.addedNodes.length; j++) {
        const node = record.addedNodes[j];
        if (isMenuPortal(node)) {
          attachPortalObserver(node);
        }
      }
    }
    if (!observedProfile?.isConnected) syncProfileObserver();
    if (touchedMenu) syncMenu();
  });

  bodyObserver.observe(document.body, { childList: true });
  for (let i = 0; i < document.body.children.length; i++) {
    const child = document.body.children[i];
    if (isMenuPortal(child)) attachPortalObserver(child);
  }
  syncProfileObserver();
  syncMenu();

  const cleanup = () => {
    bodyObserver.disconnect();
    profileObserver?.disconnect();
    profileObserver = null;
    observedProfile = null;
    for (const observer of portalObservers.values()) observer.disconnect();
    portalObservers.clear();
    document.querySelector(menuSelector)?.classList.remove("SpicyLyricsMenuHover");
    document.getElementById(itemId)?.remove();
    menuItemInstance?.deregister();
    menuItemInstance = null;
    menuItemRegistered = false;
    if (activeSettingsMenuCleanup === cleanup) activeSettingsMenuCleanup = null;
  };
  activeSettingsMenuCleanup = cleanup;
  return cleanup;
}
