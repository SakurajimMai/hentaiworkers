import type { SystemSettings } from '../../lib/server/system/domain/settings';
import type { SystemSettingsUpdateInput } from '../../lib/server/system/application/system-settings-service';

function banner(key: string, width: number, height: number): string {
  return `<script>
  atOptions = {
    'key': '${key}',
    'format': 'iframe',
    'height': ${height},
    'width': ${width},
    'params': {}
  };
</script>
<script data-cfasync="false" src="https://bauval.org/22/${key}"></script>`;
}

export const adsterraCreatives = {
  rectangle: banner('9c9bbcb732c26f0ecda060efffaf88a1', 300, 250),
  desktop: banner('726ffda437345d17f65e82f169bf9fc7', 728, 90),
  mobile: banner('81b22b25d19a89b155b8222c1db9f394', 320, 50),
};

/** Replace only the first feed slot, watch banner and in-flow reader bottom. */
export function adsterraUpdate(settings: SystemSettings): SystemSettingsUpdateInput {
  const [first, ...rest] = settings.ads.feedSlots;
  return {
    ads: {
      feedSlots: [{
        ...first,
        enabled: true,
        name: 'Adsterra 300×250',
        interval: first?.interval ?? 5,
        href: '',
        html: adsterraCreatives.rectangle,
        width: 300,
        height: 250,
      }, ...rest],
      banners: {
        watch: {
          enabled: true,
          desktopHtml: adsterraCreatives.desktop,
          mobileHtml: adsterraCreatives.mobile,
        },
      },
      reader: {
        bottom: {
          ...settings.ads.reader.bottom,
          enabled: true,
          floating: false,
          html: adsterraCreatives.rectangle,
          width: 300,
          height: 250,
        },
      },
    },
  };
}
