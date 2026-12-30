// SPDX-License-Identifier: AGPL-3.0-or-later
import React from 'react';
import { MATERIAL_SYMBOLS } from './materialSymbolPaths';

export type MaterialIconName =
  | 'keyFilled'
  | 'keyOutlined'
  | 'database'
  | 'lock'
  | 'table'
  | 'view'
  | 'column'
  | 'index'
  | 'trigger';

interface MaterialSymbolIconProps {
  readonly name: MaterialIconName;
  readonly size?: number;
  readonly className?: string;
  /** Provide an accessible label when the icon conveys standalone meaning (e.g., "Primary key"). */
  readonly label?: string;
}

/**
 * Renders an official Google Material Symbols SVG icon bundled offline (Apache 2.0).
 */
export const MaterialSymbolIcon: React.FC<MaterialSymbolIconProps> = ({
  name,
  size = 16,
  className = '',
  label,
}) => {
  const symbol = MATERIAL_SYMBOLS[name];
  if (!symbol) {
    return null;
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={symbol.viewBox}
      width={size}
      height={size}
      fill="currentColor"
      className={`sq-icon ${className}`.trim()}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {label ? <title>{label}</title> : null}
      <path d={symbol.d} />
    </svg>
  );
};

interface MaterialKeyIconProps {
  /**
   * 'filled' = Primary Key (Material Symbols `key` filled)
   * 'outlined' = Foreign Key (Material Symbols `key` outlined)
   */
  readonly variant: 'filled' | 'outlined';
  readonly size?: number;
  readonly label?: string;
  readonly className?: string;
}

/**
 * Specialized Material Symbols `key` icon:
 * - `variant="filled"` for Primary Key
 * - `variant="outlined"` for Foreign Key
 */
export const MaterialKeyIcon: React.FC<MaterialKeyIconProps> = ({
  variant,
  size = 15,
  label,
  className = '',
}) => {
  const isPrimary = variant === 'filled';
  return (
    <MaterialSymbolIcon
      name={isPrimary ? 'keyFilled' : 'keyOutlined'}
      size={size}
      className={`${isPrimary ? 'sq-icon-pk' : 'sq-icon-fk'} ${className}`.trim()}
      label={label}
    />
  );
};
