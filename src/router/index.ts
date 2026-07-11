import type { RouteLocationNormalized, RouteRecordRaw } from 'vue-router'
import { createRouter, createWebHashHistory } from 'vue-router'

import DeviceView from '../views/DeviceView.vue'
import ErrorView from '../views/ErrorView.vue'
import HomeView from '../views/HomeView.vue'
import SideBar from '../components/sidebar/SideBar.vue'
import { featureFlags } from '@/config/features'
import { useUiStore } from '@/stores/ui.ts'

export function createFastbootDiagnosticsRoutes(enabled: boolean): RouteRecordRaw[] {
  if (!enabled) return []

  return [
    {
      path: '/diagnostics/fastboot',
      name: 'fastboot_diagnostics',
      components: {
        main: () => import('@/features/fastboot-diagnostics/views/FastbootDiagnosticsView.vue')
      }
    }
  ]
}

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/xiaomi/roms',
      name: 'xiaomi_rom_catalog',
      components: {
        main: () => import('@/features/xiaomi/catalog/views/XiaomiRomCatalogView.vue')
      }
    },
    ...createFastbootDiagnosticsRoutes(featureFlags.fastbootDiagnostics),
    {
      path: '/',
      name: 'home_view',
      redirect: {
        name: 'xiaomi_rom_catalog'
      },
      components: {
        sidebar: SideBar,
        main: HomeView
      },
      children: [
        {
          path: 'devices',
          name: 'home_devices',
          component: () => import('@/components/devices-tab/DevicesTab.vue')
        },
        {
          path: 'changes',
          name: 'home_changes',
          component: () => import('@/components/changes-tab/ChangesTab.vue')
        },
        {
          path: 'verify',
          name: 'home_verify',
          component: () => import('@/components/verify-tab/VerifyTab.vue')
        },
        {
          path: 'flash/:tool(adb|fastboot|odin|amlogic)?',
          name: 'home_flash_tools',
          redirect: {
            name: 'xiaomi_rom_catalog'
          }
        }
      ]
    },
    {
      path: '/devices/:model',
      name: 'device_view',
      components: {
        sidebar: SideBar,
        main: DeviceView
      },
      props: {
        sidebar(route) {
          return {
            activeModel: route.params.model
          }
        },
        main: true
      },
      children: [
        {
          path: '',
          name: 'device_index',
          redirect: {
            name: 'device_builds'
          }
        },
        {
          path: 'builds',
          name: 'device_builds',
          component: () => import('@/components/builds-tab/BuildsTab.vue'),
          props: true
        },
        {
          path: 'changes',
          name: 'device_changes',
          component: () => import('@/components/changes-tab/ChangesTab.vue'),
          props: true
        }
      ]
    },
    {
      path: '/:model',
      children: [
        {
          path: '',
          redirect: {
            name: 'device_builds'
          }
        },
        {
          path: 'changes',
          redirect: {
            name: 'device_changes'
          }
        }
      ]
    },
    {
      path: '/error',
      name: 'error',
      props: true,
      components: {
        sidebar: SideBar,
        main: ErrorView
      }
    },
    {
      path: '/:pathMatch(.*)*',
      name: '404',
      props: {
        main: {
          message: '404 Not Found'
        }
      },
      components: {
        sidebar: SideBar,
        main: ErrorView
      }
    }
  ]
})

router.beforeEach((to: RouteLocationNormalized) => {
  if (to.name !== 'error') useUiStore().setError(undefined)
})

export default router
