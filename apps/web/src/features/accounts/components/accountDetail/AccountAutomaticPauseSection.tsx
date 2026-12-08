import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { IconPower } from '@/components/ui/icons';
import {
  ACCOUNT_AUTOMATIC_PAUSE_TITLE_KEY,
  type AccountAutomaticPausePresentation,
} from '@/features/accounts/model/accountAutomaticPause';
import { AccountDetailFieldValue } from './AccountDetailFieldList';
import styles from '@/features/accounts/AccountsPage.module.scss';

export interface AccountAutomaticPauseSectionProps {
  presentation: AccountAutomaticPausePresentation;
}

const fieldByKey = (presentation: AccountAutomaticPausePresentation, key: string) =>
  presentation.fields.find((field) => field.key === key) ?? null;

export function AccountAutomaticPauseSection({
  presentation,
}: AccountAutomaticPauseSectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const stateBadgeClass =
    presentation.state === 'off' ? styles.badgeBad : styles.badgeGood;
  const reasonField = fieldByKey(presentation, 'automaticPauseReason');
  const observedField = fieldByKey(presentation, 'automaticPauseObservedAt');
  const nextReviewField = fieldByKey(presentation, 'automaticPauseNextReview');

  return (
    <section
      className={styles.overviewDecisionCard}
      aria-labelledby={headingId}
      data-overview-section="automatic-pause"
      data-overview-auto-pause={presentation.state}
    >
      <div className={styles.overviewCardHeader}>
        <div className={styles.overviewSectionHeading}>
          <span className={styles.overviewSectionIcon} aria-hidden="true">
            <IconPower size={19} />
          </span>
          <h3 id={headingId}>{t(ACCOUNT_AUTOMATIC_PAUSE_TITLE_KEY)}</h3>
        </div>
        <span className={`${styles.badge} ${stateBadgeClass}`}>
          {t(presentation.stateLabelKey)}
        </span>
      </div>
      {reasonField ? (
        <p className={styles.overviewDecisionReason}>
          <AccountDetailFieldValue field={reasonField} />
        </p>
      ) : null}
      <div className={styles.overviewEvidenceRow}>
        <div>
          <span>{t('accounts.detail_overview_auto_pause_observed')}</span>
          <strong>
            {observedField ? <AccountDetailFieldValue field={observedField} /> : null}
          </strong>
        </div>
        <div>
          <span>{t('accounts.detail_overview_auto_pause_next_review')}</span>
          <strong>
            {nextReviewField ? <AccountDetailFieldValue field={nextReviewField} /> : null}
          </strong>
        </div>
      </div>
    </section>
  );
}