"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

interface ModalProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	children: React.ReactNode;
	footer?: React.ReactNode;
	maxWidth?: "sm" | "md" | "lg" | "xl" | "2xl" | "4xl" | "5xl";
}

const maxWidthMap = {
	sm: "max-w-sm",
	md: "max-w-md",
	lg: "max-w-lg",
	xl: "max-w-xl",
	"2xl": "max-w-2xl",
	"4xl": "max-w-4xl",
	"5xl": "max-w-5xl",
};

export function Modal({
	open,
	onOpenChange,
	title,
	description,
	children,
	footer,
	maxWidth = "5xl",
}: ModalProps) {
	return (
		<DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[1.5px] transition-opacity duration-150" />
				<DialogPrimitive.Content
					className={cn(
						"fixed left-[50%] top-[50%] z-50 flex flex-col w-[calc(100%-2rem)] max-h-[90vh] translate-x-[-50%] translate-y-[-50%] rounded-[10px] border border-border bg-card p-0 shadow-[var(--shadow-overlay)] [animation:modal-enter_180ms_var(--ease-out)]",
						maxWidthMap[maxWidth],
					)}
				>
					{/* Fixed Header */}
					<div className="flex items-center justify-between border-b border-border px-6 py-4">
						<div>
							<DialogPrimitive.Title className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
								{title}
							</DialogPrimitive.Title>
							{description && (
								<DialogPrimitive.Description className="mt-0.5 text-xs text-muted-foreground">
									{description}
								</DialogPrimitive.Description>
							)}
						</div>
						<DialogPrimitive.Close className="p-1.5 rounded-[6px] border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground">
							<X className="h-4 w-4" />
							<span className="sr-only">Tutup</span>
						</DialogPrimitive.Close>
					</div>

					{/* Scrollable Body */}
					<div className="flex-1 overflow-y-auto p-6">{children}</div>

					{/* Fixed Footer */}
					{footer && (
						<div className="flex items-center justify-end gap-3 border-t border-border bg-muted/20 px-6 py-3">
							{footer}
						</div>
					)}
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
