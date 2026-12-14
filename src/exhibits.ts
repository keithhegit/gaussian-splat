/** The two file choices for one card share a calibrated camera and AR placement. */
const base = 'https://glb.keithhe.com/ar';

export const exhibits = [
    {
        key: 'window-room', kind: 'room', title: '窗边客厅', tag: 'Interior', cover: 'window-room',
        description: '切换窗边和钢琴视角，对照扫描与网格。',
        variants: [
            { key: 'window-room', label: 'SPZ', url: base + '/spz/window-room.spz' },
            { key: 'window-room-glb', label: 'GLB', url: base + '/glb/window-room/world.glb' },
        ],
    },
    {
        key: 'suturwraith', kind: 'portrait', title: 'Suturwraith', tag: 'Portrait', cover: 'suturwraith-full',
        description: '拖动旋转，或在 AR 中放置人像。',
        variants: [
            { key: 'suturwraith', label: 'SPZ', url: base + '/spz/suturwraith-full.spz' },
            { key: 'suturwraith-ply', label: 'PLY', url: base + '/ply/suturwraith_splat_full.ply' },
        ],
    },
] as const;

export function findExhibit(key: string) {
    return exhibits.find(card => card.variants.some(variant => variant.key === key));
}

export function addExhibits() {
    const carousel = document.getElementById('scene-carousel')!;
    const selector = document.getElementById('scene-selector') as HTMLSelectElement;
    const cards = document.createDocumentFragment();
    const options = document.createDocumentFragment();
    carousel.querySelector('.is-active')?.classList.remove('is-active');
    for (const exhibit of exhibits) {
        const card = document.createElement('div');
        card.className = 'scene-card';
        card.dataset.scene = exhibit.key;
        card.style.setProperty('--scene-bg', 'url("' + base + '/spz/pic/' + exhibit.cover + '.png")');
        card.innerHTML = '<div class="scene-card__content">' +
            '<div class="scene-card__tags"><span class="tag">WebXR</span><span class="tag"></span></div>' +
            '<div class="scene-card__title"></div><div class="scene-card__desc"></div>' +
            '<div class="scene-card__actions"></div></div>';
        card.querySelector('.tag:last-child')!.textContent = exhibit.tag;
        card.querySelector('.scene-card__title')!.textContent = exhibit.title;
        card.querySelector('.scene-card__desc')!.textContent = exhibit.description;
        for (const variant of exhibit.variants) {
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'scene-action';
            action.dataset.scene = variant.key;
            action.textContent = variant.label + ' 预览';
            card.querySelector('.scene-card__actions')!.append(action);
            options.append(new Option(exhibit.title + ' · ' + variant.label, variant.key));
        }
        cards.append(card);
    }
    cards.firstElementChild?.classList.add('is-active');
    carousel.prepend(cards);
    selector.prepend(options);
}
