import { CAMPAIGN_STATUS_META, type CampaignStatus } from '../../lib/shared-types.ts';

interface CampaignStatusBadgeProps {
  status: CampaignStatus;
  showDot?: boolean;
}

export function CampaignStatusBadge({ status, showDot = true }: CampaignStatusBadgeProps) {
  const meta = CAMPAIGN_STATUS_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.colorClass}`}>
      {showDot && <span className={`w-2 h-2 rounded-full ${meta.dotColor}`} />}
      <span>{meta.label}</span>
    </span>
  );
}
