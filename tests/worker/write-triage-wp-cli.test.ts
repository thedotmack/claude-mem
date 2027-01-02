import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('wp-cli writes', () => {
  it.each([
    'wp core install --url=example.com',
    'wp core update',
    'wp core download',
    'wp plugin install woocommerce',
    'wp plugin activate woocommerce',
    'wp plugin delete hello',
    'wp theme install astra',
    'wp theme activate astra',
    'wp theme update astra',
    'wp user create bob bob@example.com --role=editor',
    'wp user delete bob',
    'wp user set-role bob administrator',
    'wp db import backup.sql',
    'wp db export backup.sql',
    'wp db reset --yes',
    'wp db query "UPDATE wp_options SET option_value=1"',
    'wp option update siteurl https://example.com',
    'wp option add my_option value',
    'wp option delete old_option',
    'wp post create --post_title=Hello',
    'wp post delete 12',
    'wp media import photo.jpg',
    'wp media regenerate --yes',
    'wp package install wp-cli/envoy',
    'wp rewrite flush',
    'wp config set WP_DEBUG true',
    'wp config create --dbname=wp',
    'wp search-replace old.com new.com',
    'wp import content.xml --authors=create',
    'wp network meta update 1 site_name Site',
    'cd public_html && wp core update',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'wp core version',
    'wp core verify-checksums',
    'wp core is-installed',
    'wp plugin list',
    'wp plugin status woocommerce',
    'wp theme list',
    'wp user list',
    'wp user get bob',
    'wp db check',
    'wp db tables',
    'wp db search hello',
    'wp option get siteurl',
    'wp option list',
    'wp post list',
    'wp post get 12 --field=post_title',
    'wp media list',
    'wp package list',
    'wp config get WP_DEBUG',
    'wp search-replace old.com new.com --dry-run',
    'wp rewrite list',
    'wp cache flush',
    'wp cron event list',
    'wp export --dir=/tmp',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
