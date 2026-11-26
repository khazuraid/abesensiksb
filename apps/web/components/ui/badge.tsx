import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
	"inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium rounded-[6px] border transition-colors",
	{
		variants: {
			variant: {
				default: "border-border bg-muted text-muted-foreground",
				secondary: "border-border bg-card text-foreground",
				success: "border-[#bbf7d0] bg-[#f0fdf4] text-[#15803d]",
				warning: "border-[#fde68a] bg-[#fffbeb] text-[#b45309]",
				destructive: "border-[#fecaca] bg-[#fef2f2] text-[#b91c1c]",
				info: "border-[#bfdbfe] bg-[#eff6ff] text-[#1d4ed8]",
				outline: "border-border-strong text-foreground bg-transparent",
			},
		},
		defaultVariants: {
			variant: "default",
		},
	},
);

export interface BadgeProps
	extends React.HTMLAttributes<HTMLDivElement>,
		VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
	return (
		<div className={cn(badgeVariants({ variant }), className)} {...props} />
	);
}

export { Badge, badgeVariants };
