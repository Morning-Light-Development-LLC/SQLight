// SPDX-License-Identifier: AGPL-3.0-or-later
import React from 'react';

interface LiveAnnouncerProps {
  readonly politeMessage: string;
  readonly assertiveMessage: string;
}

/**
 * Screen-reader status announcer for query results, CRUD operations, FK navigation, and errors.
 */
export const LiveAnnouncer: React.FC<LiveAnnouncerProps> = ({
  politeMessage,
  assertiveMessage,
}) => {
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {politeMessage}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
        {assertiveMessage}
      </div>
    </>
  );
};
