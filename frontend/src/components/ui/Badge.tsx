'use client';

import { ProductStatus } from '@/lib/api';
import { getStatusLabel, getStatusColor, cn } from '@/lib/utils';

interface StatusBadgeProps {
  status: ProductStatus;
  className?: string;
  platform?: string;
}

export function StatusBadge({ status, className, platform }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
        getStatusColor(status),
        className
      )}
    >
      {platform ? platform + ' · ' : ''}{getStatusLabel(status)}
    </span>
  );
}
