"use client";

import {
	ClipboardList,
	Clock3,
	LayoutDashboard,
	Menu,
	Monitor,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";
import { fallbackRole } from "@/components/app-shell";
import api from "@/lib/api";
import { useUiStore } from "@/lib/stores/ui-store";
import { cn } from "@/lib/utils";

const PRIMARY_TABS = [
	{ label: "Ringkasan", href: "/dashboard", icon: LayoutDashboard },
	{ label: "Log", href: "/logs", icon: Clock3 },
	{ label: "Rekap", href: "/daily-recap", icon: ClipboardList },
	{ label: "Perangkat", href: "/devices", icon: Monitor },
] as const;

export function MobileBottomNav() {
	const pathname = usePathname();
	const { setMobileNavOpen } = useUiStore();
	const [role, setRole] = React.useState<"ADMIN" | "HRD" | "USER" | null>(null);

	React.useEffect(() => {
		api
			.get("/auth/me")
			.then(({ data }) => setRole(fallbackRole(data?.role)))
			.catch(() => undefined);
	}, []);

	if (role !== "ADMIN" && role !== "HRD") return null;

	return (
		<nav
			aria-label="Navigasi utama mobile"
			className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom)] md:hidden"
		>
			<div className="grid h-14 grid-cols-5 items-stretch">
				{PRIMARY_TABS.map((tab) => {
					const Icon = tab.icon;
					const isActive =
						tab.href === "/dashboard"
							? pathname === "/dashboard"
							: pathname.startsWith(tab.href);
					return (
						<Link
							key={tab.href}
							href={tab.href}
							aria-current={isActive ? "page" : undefined}
							className={cn(
								"flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/25",
								isActive
									? "text-primary font-semibold"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							<Icon
								className={cn(
									"h-4 w-4",
									isActive ? "text-primary" : "text-muted-foreground",
								)}
							/>
							<span className="truncate">{tab.label}</span>
						</Link>
					);
				})}
				<button
					type="button"
					onClick={() => setMobileNavOpen(true)}
					aria-label="Menu lainnya"
					className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/25"
				>
					<Menu className="h-4 w-4" />
					<span>Lainnya</span>
				</button>
			</div>
		</nav>
	);
}
